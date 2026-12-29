import type { Context } from "@deepseek-ai/cordis";
import type { Agent, AgentHandle, AgentSetup } from "@deepseek-ai/dsh-agent";
import type {} from "../session-ownership/index.ts";
import { createUserMessage, errorChain } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import {
    validateObject,
    validateString,
    validateSessionId
} from "../../utils/validation.ts";
import { readMessage } from "../../utils/session-message.ts";

import type {
    AgentInfo,
    AgentMessageEvent,
    AgentRequest,
    AgentStatusEvent,
    CreateAgentRequest,
    CreateAgentResponse,
    DisposeAgentResponse,
    ModelSelection,
    RestoreAgentRequest,
    SendAgentRequest,
    SendAgentResponse
} from "./types.ts";

export const name = "agent-lifecycle";
export const inject = ["agents", "sessionPersistence", "sessionOwnership"];

declare module "@deepseek-ai/cordis"
{
    interface Events
    {
        "agent-lifecycle/status"(data: AgentStatusEvent): void;
        "agent-lifecycle/message"(data: AgentMessageEvent): void;
    }

    interface Context
    {
        agentLifecycle: AgentLifecycle;
    }
}

export interface AgentLifecycle
{
    create(request: CreateAgentRequest | undefined, signal: AbortSignal): Promise<CreateAgentResponse>;
    list(request: undefined, signal: AbortSignal): AgentInfo[];
    get(request: AgentRequest, signal: AbortSignal): AgentInfo;
    send(request: SendAgentRequest, signal: AbortSignal): SendAgentResponse;
    dispose(request: AgentRequest, signal: AbortSignal): Promise<DisposeAgentResponse>;
    restore(request: RestoreAgentRequest, signal: AbortSignal): Promise<AgentInfo>;
}

export function apply(ctx: Context): void
{
    const defaultModel: ModelSelection = {
        provider: process.env.CORE_PROVIDER || "polza",
        model: process.env.CORE_MODEL || "openai/gpt-6-luna"
    };

    const handles = new Map<SessionId, AgentHandle>();
    const operations = new Map<SessionId, Promise<unknown>>();

    // пропущенные сообщения при создании агента, так как еще до восстановления он может генерировать события
    const opening = new Map<Agent, (() => void)[]>();
    const lifetime = new AbortController();

    function check(signal: AbortSignal): void
    {
        lifetime.signal.throwIfAborted();
        signal.throwIfAborted();
    }

    function report(error: unknown): void
    {
        ctx.logger.warn(error instanceof Error ? error : new Error(String(error)));
    }

    function status(data: AgentStatusEvent): void
    {
        if (!lifetime.signal.aborted)
            ctx.emit("agent-lifecycle/status", data);
    }

    function message(data: AgentMessageEvent): void
    {
        if (!lifetime.signal.aborted)
            ctx.emit("agent-lifecycle/message", data);
    }

    function owns(agent: Agent): boolean
    {
        return ctx.sessionOwnership.get(agent.id) === "standalone" &&
            handles.get(agent.id)?.agent === agent;
    }

    function info(agent: Agent): AgentInfo
    {
        const model = agent.model.current();
        const cwd = agent.session.header.cwd;

        if (!model)
        {
            throw new Error(`Agent ${agent.id} has no model selection`);
        }

        if (!cwd)
        {
            throw new Error(`Agent ${agent.id} has no working directory`);
        }

        return {
            agentId: agent.id,
            sessionId: agent.session.id,
            cwd,
            status: agent.status,
            model: { provider: model.provider, model: model.model }
        };
    }

    function get(id: SessionId): Agent
    {
        const agent = ctx.agents.get(id);

        if (!agent || !owns(agent))
        {
            throw new Error(`Agent not found: ${id}`);
        }

        return agent;
    }

    function publish(agent: Agent, notify: () => void): void
    {
        // Resume can wake pending input before its handle is returned.
        const buffer = opening.get(agent);

        if (buffer)
        {
            buffer.push(notify);
        }
        else if (owns(agent))
        {
            notify();
        }
    }

    function run<T>(id: SessionId, operation: () => Promise<T>): Promise<T>
    {
        // Reserve the identity before entering any native async operation.
        const pending = Promise.resolve().then(operation).finally(() =>
        {
            operations.delete(id);
        });

        operations.set(id, pending);
        return pending;
    }

    async function open(
        signal: AbortSignal,
        factory: (setup: AgentSetup, signal: AbortSignal) => Promise<AgentHandle>,
        selection?: ModelSelection
    ): Promise<AgentInfo>
    {
        let agent: Agent | undefined;
        let handle: AgentHandle | undefined;

        try
        {
            check(signal);
            handle = await factory((_agentCtx, nativeAgent) =>
            {
                agent = nativeAgent;
                opening.set(nativeAgent, []);

                // Options alone are not persisted until a model request is made.
                if (selection)
                {
                    nativeAgent.model.select(selection);
                }
            }, AbortSignal.any([signal, lifetime.signal]));

            check(signal);

            const result = info(handle.agent);
            const buffer = opening.get(handle.agent) ?? [];

            handles.set(handle.agent.id, handle);
            opening.delete(handle.agent);

            status({ type: "created", agent: result });

            for (const notify of buffer)
            {
                notify();
            }

            return result;
        }
        catch (error)
        {
            if (handle)
            {
                try
                {
                    await handle.dispose();
                }
                catch (cleanupError)
                {
                    report(cleanupError);
                    throw new AggregateError([error, cleanupError], "Agent creation rollback failed");
                }
            }

            throw error;
        }
        finally
        {
            if (agent) opening.delete(agent);
        }
    }

    async function agent_create(request: unknown, signal: AbortSignal): Promise<CreateAgentResponse>
    {
        const input = validateObject(request, "cwd", "model");
        const cwd = resolve(validateString(input.cwd, "cwd"));

        const model = input.model === undefined
            ? defaultModel
            : validateObject(input.model, "provider", "model");

        const selection: ModelSelection = {
            provider: validateString(model.provider, "model.provider"),
            model: validateString(model.model, "model.model")
        };

        check(signal);

        if (!(await stat(cwd)).isDirectory())
        {
            throw new Error(`Not a directory: ${cwd}`);
        }

        check(signal);
        const id = SessionId(randomUUID());
        ctx.sessionOwnership.set(id, "standalone");

        return run(id, () => open(signal, (setup, creationSignal) => ctx.agents.create({
            sessionId: id,
            meta: { cwd },
            agentOptions: selection,
            setup,
            signal: creationSignal
        }), selection));
    }

    function agent_list(request: unknown, signal: AbortSignal): AgentInfo[]
    {
        if (request !== undefined && request !== null)
        {
            validateObject(request);
        }

        check(signal);
        return ctx.agents.list().filter(owns).map(info);
    }

    function agent_get(request: unknown, signal: AbortSignal): AgentInfo
    {
        const input = validateObject(request, "agentId");
        const id = validateSessionId(input.agentId, "agentId");

        check(signal);
        return info(get(id));
    }

    function agent_send(request: unknown, signal: AbortSignal): SendAgentResponse
    {
        const input = validateObject(request, "agentId", "prompt");
        const id = validateSessionId(input.agentId, "agentId");
        const prompt = validateString(input.prompt, "prompt");
        const agent = get(id);

        if (operations.has(id))
        {
            throw new Error(`Agent lifecycle operation in progress: ${id}`);
        }

        check(signal);

        agent.followup(createUserMessage({
            content: [{ type: "text", text: prompt }],
            source: { kind: "user" }
        }));

        return { accepted: true };
    }

    async function agent_dispose(request: unknown, signal: AbortSignal): Promise<DisposeAgentResponse>
    {
        const input = validateObject(request, "agentId");
        const id = validateSessionId(input.agentId, "agentId");

        check(signal);

        if (operations.has(id))
        {
            throw new Error(`Agent lifecycle operation in progress: ${id}`);
        }

        const agent = get(id);
        const handle = handles.get(id)!;

        return run(id, async () =>
        {
            check(signal);

            if (agent.status !== "idle")
            {
                throw new Error(`Agent is busy: ${id}`);
            }

            try
            {
                await handle.dispose();
            }
            finally
            {
                if (ctx.agents.get(id) !== agent) handles.delete(id);
            }

            handles.delete(id);
            status({ type: "disposed", agentId: id });
            return { disposed: true };
        });
    }

    async function agent_restore(request: unknown, signal: AbortSignal): Promise<AgentInfo>
    {
        const input = validateObject(request, "sessionId");
        const id = validateSessionId(input.sessionId, "sessionId");
        if (ctx.sessionOwnership.get(id) !== "standalone")
            throw new Error(`Session not found: ${id}`);

        // Concurrent restores wait for the owner, not for a second native resume.
        while (operations.has(id))
        {
            check(signal);
            await operations.get(id)?.catch(() => undefined);
        }

        check(signal);
        const agent = ctx.agents.get(id);

        if (agent)
        {
            if (!owns(agent)) throw new Error(`Session already has another live agent: ${id}`);
            return info(agent);
        }

        return run(id, () => open(signal, (setup, creationSignal) => ctx.agents.resume({
            resumeSessionId: id,
            agentOptions: defaultModel,
            setup,
            signal: creationSignal
        })));
    }

    ctx.on("agent/status", ({ agent, status: state }) =>
    {
        publish(agent, () => status({ type: state, agentId: agent.id }));
    });

    ctx.on("agent/error", ({ agent, error }) =>
    {
        const detail = errorChain(error);
        publish(agent, () => status({ type: "error", agentId: agent.id, message: detail }));
    });

    ctx.on("session/event", (session, event) =>
    {
        const agent = ctx.agents.get(session.id);

        if (!agent || agent.session !== session) return;

        if (event.seq < session.firstLiveSeq) return;

        const entry = readMessage(event);
        if (!entry) return;

        publish(agent, () => message({ agentId: agent.id, sessionId: session.id, ...entry }));
    });

    ctx.on("agent/disposed", ({ agent }) =>
    {
        if (!owns(agent) || operations.has(agent.id)) return;

        handles.delete(agent.id);
        status({ type: "disposed", agentId: agent.id });
    });

    ctx.effect(() => async () =>
    {
        lifetime.abort();
        await Promise.allSettled(operations.values());

        const results = await Promise.allSettled([...handles.values()].map(handle => handle.dispose()));

        handles.clear();
        opening.clear();

        for (const result of results)
        {
            if (result.status === "rejected") report(result.reason);
        }
    });

    const service: AgentLifecycle =
    {
        create: agent_create,
        list: agent_list,
        get: agent_get,
        send: agent_send,
        dispose: agent_dispose,
        restore: agent_restore
    };

    ctx.provide("agentLifecycle", service);
}
