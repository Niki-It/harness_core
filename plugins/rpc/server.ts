import type { Context } from "@deepseek-ai/cordis";
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:net";
import type { Socket } from "node:net";
import {
    createMessageConnection,
    ErrorCodes,
    ResponseError
} from "vscode-jsonrpc/node.js";
import type { CancellationToken, MessageConnection } from "vscode-jsonrpc/node.js";
import { getEndpoint } from "../../rpc-endpoint.ts";

export type RpcHandler<TRequest, TResponse> = (
    request: TRequest,
    signal: AbortSignal
) => TResponse | Promise<TResponse>;

export interface RpcService
{
    register<TRequest, TResponse>(
        method: string,
        handler: RpcHandler<TRequest, TResponse>
    ): () => void;

    emit<T>(event: string, data: T): Promise<void>;
}

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        rpc: RpcService;
    }
}

interface Registration
{
    handler: RpcHandler<unknown, unknown>;
    lifetime: AbortController;
}

function checkToken(params: unknown, expected: Buffer): boolean
{
    if (
        typeof params !== "object" ||
        params === null ||
        !("token" in params) ||
        typeof params.token !== "string"
    )
    {
        return false;
    }

    const provided = Buffer.from(params.token);

    return provided.length === expected.length &&
        timingSafeEqual(provided, expected);
}

export async function startServer(ctx: Context): Promise<RpcService>
{
    const token = process.env.CORE_TOKEN;

    if (!token || token.length < 24)
    {
        throw new Error("CORE_TOKEN is required (at least 24 characters)");
    }

    const expected = Buffer.from(token);
    const endpoint = getEndpoint();
    const handlers = new Map<string, Registration>();
    const clients = new Set<Socket>();
    const connections = new Set<MessageConnection>();

    const rpc: RpcService =
    {
        register<TRequest, TResponse>(
            method: string,
            handler: RpcHandler<TRequest, TResponse>
        ): () => void
        {
            if (!method || method.startsWith("rpc/") || method.startsWith("$/"))
            {
                throw new Error(`Reserved or invalid RPC method: ${method}`);
            }

            if (handlers.has(method))
            {
                throw new Error(`RPC method already registered: ${method}`);
            }

            const entry: Registration =
            {
                // The caller must validate untrusted input at runtime.
                handler: (request, signal) => handler(request as TRequest, signal),
                lifetime: new AbortController()
            };

            handlers.set(method, entry);

            return () =>
            {
                if (handlers.get(method) !== entry)
                    return;

                handlers.delete(method);
                entry.lifetime.abort();
            };
        },

        async emit<T>(event: string, data: T): Promise<void>
        {
            if (!event || event.startsWith("rpc/") || event.startsWith("$/"))
            {
                throw new Error(`Reserved or invalid RPC event: ${event}`);
            }

            await Promise.allSettled(
                [...connections].map(async connection =>
                {
                    await connection.sendNotification(event, data);
                })
            );
        }
    };

    const server = createServer(socket =>
    {
        clients.add(socket);

        const lifetime = new AbortController();
        const connection = createMessageConnection(socket, socket);
        let authenticated = false;
        let closed = false;

        const authTimer = setTimeout(() => socket.destroy(), 10000);

        function close(): void
        {
            if (closed)
                return;

            closed = true;

            clearTimeout(authTimer);
            lifetime.abort();
            clients.delete(socket);
            connections.delete(connection);
            connection.dispose();
            socket.destroy();
        }

        socket.once("close", close);
        socket.on("error", close);
        connection.onClose(close);
        connection.onError(close);

        connection.onRequest(async (
            method: string,
            params: unknown,
            cancellation: CancellationToken
        ) =>
        {
            if (method === "rpc/authenticate")
            {
                if (!checkToken(params, expected))
                {
                    throw new ResponseError(-32001, "Unauthorized");
                }

                authenticated = true;
                connections.add(connection);
                clearTimeout(authTimer);

                return { authenticated: true };
            }

            if (!authenticated)
            {
                throw new ResponseError(-32001, "Unauthorized");
            }

            const entry = handlers.get(method);

            if (!entry)
            {
                throw new ResponseError(ErrorCodes.MethodNotFound, method);
            }

            const request = new AbortController();
            const subscription = cancellation.onCancellationRequested(() =>
            {
                request.abort();
            });

            if (cancellation.isCancellationRequested)
                request.abort();

            const signal = AbortSignal.any([
                request.signal,
                lifetime.signal,
                entry.lifetime.signal
            ]);

            try
            {
                signal.throwIfAborted();

                const result = await entry.handler(params, signal);
                signal.throwIfAborted();

                return result;
            }
            catch (error)
            {
                if (signal.aborted)
                {
                    // Conventional request-cancelled error code.
                    throw new ResponseError(-32800, "Request cancelled");
                }

                throw error;
            }
            finally
            {
                subscription.dispose();
            }
        });

        connection.listen();
    });

    ctx.effect(() => async () =>
    {
        for (const entry of handlers.values())
        {
            entry.lifetime.abort();
        }

        handlers.clear();
        connections.clear();

        for (const socket of clients)
        {
            socket.destroy();
        }

        if (!server.listening)
            return;

        await new Promise<void>((resolve, reject) =>
        {
            server.close(error =>
            {
                if (error)
                    reject(error);
                else
                    resolve();
            });
        });
    });

    await new Promise<void>((resolve, reject) =>
    {
        const onError = (error: Error) => reject(error);
        server.once("error", onError);

        server.listen(endpoint, () =>
        {
            server.removeListener("error", onError);
            server.on("error", error => ctx.logger.warn(error));
            resolve();
        });
    });

    ctx.logger.info(`[RPC] Listening: ${endpoint.host}:${endpoint.port}`);

    return rpc;
}
