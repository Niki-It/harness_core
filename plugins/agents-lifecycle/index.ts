import type { Context } from "@deepseek-ai/cordis";
import type { Agent, AgentHandle, AgentSetup } from "@deepseek-ai/dsh-agent";
import type {} from "../rpc/index.ts";
import { createUserMessage, errorChain } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import type {
    AgentEvents,
    AgentInfo,
    AgentMessageEvent,
    AgentRequest,
    AgentsAPI,
    AgentStatusEvent,
    CreateAgentRequest,
    CreateAgentResponse,
    DisposeAgentResponse,
    ModelSelection,
    RestoreAgentRequest,
    SendAgentRequest,
    SendAgentResponse
} from "./api.ts";

export const name = "agent-lifecycle";
export const inject = ["agents", "sessionPersistence", "rpc"];

// проверка на содержание нужных полей
function object(value: unknown, ...fields: string[]): Record<string, unknown>
{
    if (typeof value !== "object" || value === null || Array.isArray(value))
    {
        throw new Error("Expected an object");
    }

    const input = value as Record<string, unknown>;

    for (const key of Object.keys(input))
    {
        if (!fields.includes(key)) throw new Error(`Unexpected parameter: ${key}`);
    }

    return input;
}
// проверка строк на ненужные пробелмы и нулевые символы
function nonEmpty(value: unknown, field: string): string
{
    if (typeof value !== "string" || !value.trim() || value.includes("\0"))
    {
        throw new Error(`Expected a non-empty ${field}`);
    }

    return value;
}
// проверка того, что sessionID не содержит ненужных данных, неподдерживаемых ОС для сохранения данных
function sessionId(value: unknown, field: string): SessionId
{
    const id = nonEmpty(value, field);

    if (id === "." || id === ".." || /[\\/:]/.test(id))
    {
        throw new Error(`Invalid ${field}`);
    }

    return SessionId(id);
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

    function emit<K extends keyof AgentEvents>(event: K, data: AgentEvents[K]): void
    {
        if (lifetime.signal.aborted) return;

        try
        {
            void ctx.rpc.emit(event, data).catch(report);
        }
        catch (error)
        {
            report(error);
        }
    }

    function status(data: AgentStatusEvent): void
    {
        emit("agent_status" satisfies keyof AgentEvents, data);
    }

    function message(data: AgentMessageEvent): void
    {
        emit("agent_message" satisfies keyof AgentEvents, data);
    }

    function owns(agent: Agent): boolean
    {
        return handles.get(agent.id)?.agent === agent;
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
        const input = object(request, "cwd", "model");
        const cwd = resolve(nonEmpty(input.cwd, "cwd"));

        const model = input.model === undefined ? defaultModel : object(input.model, "provider", "model");

        const selection: ModelSelection = {
            provider: nonEmpty(model.provider, "model.provider"),
            model: nonEmpty(model.model, "model.model")
        };

        check(signal);

        if (!(await stat(cwd)).isDirectory())
        {
            throw new Error(`Not a directory: ${cwd}`);
        }

        check(signal);
        const id = SessionId(randomUUID());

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
        if (request !== undefined && request !== null) object(request);

        check(signal);
        return ctx.agents.list().filter(owns).map(info);
    }

    function agent_get(request: unknown, signal: AbortSignal): AgentInfo
    {
        const id = sessionId(object(request, "agentId").agentId, "agentId");

        check(signal);
        return info(get(id));
    }

    function agent_send(request: unknown, signal: AbortSignal): SendAgentResponse
    {
        const input = object(request, "agentId", "prompt");
        const id = sessionId(input.agentId, "agentId");
        const prompt = nonEmpty(input.prompt, "prompt");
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
        const id = sessionId(object(request, "agentId").agentId, "agentId");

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
        const id = sessionId(object(request, "sessionId").sessionId, "sessionId");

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

        if (event.type !== "user/message" && event.type !== "assistant/message") return;
        if (event.surfaceOp !== "append") return;
        if (event.type === "user/message" && event.data.source.kind !== "user") return;
        if (event.type === "assistant/message" && event.data.interrupted) return;

        const role = event.type === "user/message" ? "user" : "assistant";
        const blocks = event.type === "user/message" ? event.data.content : event.data.message.content;
        const content = blocks.flatMap(block => block.type === "text" ? [block.text] : []).join("");

        if (!content.trim()) return;

        publish(agent, () => message({ agentId: agent.id, role, content }));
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

    ctx.effect(() => ctx.rpc.register<CreateAgentRequest | undefined, CreateAgentResponse>(
        "agent_create" satisfies keyof AgentsAPI, agent_create
    ));
    ctx.effect(() => ctx.rpc.register<undefined, AgentInfo[]>(
        "agent_list" satisfies keyof AgentsAPI, agent_list
    ));
    ctx.effect(() => ctx.rpc.register<AgentRequest, AgentInfo>(
        "agent_get" satisfies keyof AgentsAPI, agent_get
    ));
    ctx.effect(() => ctx.rpc.register<SendAgentRequest, SendAgentResponse>(
        "agent_send" satisfies keyof AgentsAPI, agent_send
    ));
    ctx.effect(() => ctx.rpc.register<AgentRequest, DisposeAgentResponse>(
        "agent_dispose" satisfies keyof AgentsAPI, agent_dispose
    ));
    ctx.effect(() => ctx.rpc.register<RestoreAgentRequest, AgentInfo>(
        "agent_restore" satisfies keyof AgentsAPI, agent_restore
    ));
}
