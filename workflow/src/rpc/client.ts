import { once } from "node:events";
import { createConnection } from "node:net";
import type { Socket } from "node:net";
import { createMessageConnection } from "vscode-jsonrpc/node.js";
import type { MessageConnection } from "vscode-jsonrpc/node.js";

export interface RpcClient
{
    request(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export class CoreClient implements RpcClient
{
    private readonly signal: AbortSignal;
    private socket?: Socket;
    private connection?: MessageConnection;
    private ready?: Promise<MessageConnection>;
    private closed = false;

    constructor(signal: AbortSignal)
    {
        this.signal = signal;
        signal.addEventListener("abort", this.close, { once: true });
    }

    public async request(method: string, params?: Record<string, unknown>): Promise<unknown>
    {
        this.signal.throwIfAborted();

        if (this.closed)
            throw new Error("Core RPC client is closed");

        // Concurrent first requests share the same authentication handshake.
        const connection = await (this.ready ??= this.connect());
        this.signal.throwIfAborted();

        return params === undefined
            ? connection.sendRequest(method)
            : connection.sendRequest(method, params);
    }

    private async connect(): Promise<MessageConnection>
    {
        const token = process.env.CORE_TOKEN;

        if (!token || token.length < 24)
            throw new Error("CORE_TOKEN is required (at least 24 characters)");

        const value = process.env.CORE_RPC_PORT?.trim() || "7410";
        const port = Number(value);

        if (!/^\d+$/.test(value) || port < 1 || port > 65535)
            throw new Error("CORE_RPC_PORT must be an integer from 1 to 65535");

        const socket = createConnection({ host: "127.0.0.1", port });
        this.socket = socket;

        try
        {
            await once(socket, "connect", { signal: this.signal });
            this.signal.throwIfAborted();

            const connection = createMessageConnection(socket, socket);
            this.connection = connection;
            connection.onClose(this.close);
            connection.onError(this.close);
            connection.listen();

            const reply = await connection.sendRequest<{ authenticated: boolean }>(
                "rpc/authenticate", { token }
            );

            if (reply?.authenticated !== true)
                throw new Error("Core authentication failed");

            return connection;
        }
        catch (error)
        {
            this.close();

            throw error;
        }
    }

    public readonly close = (): void =>
    {
        if (this.closed)
            return;

        this.closed = true;
        this.signal.removeEventListener("abort", this.close);
        this.connection?.dispose();
        this.socket?.destroy();
    };
}
