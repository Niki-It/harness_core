import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { errorChain } from "@deepseek-ai/dsh-llm";
import type { JsonSchemaNode } from "@deepseek-ai/dsh-tools";
import { Execution, type JsonValue } from "./execution.ts";

export type { JsonValue } from "./execution.ts";

export const name = "agent-execution";
export const inject = ["agents", "tools", "systemPrompt"];

export interface AgentExecutionService
{
    run(
        agent: Agent,
        input: JsonValue,
        outputSchema: JsonSchemaNode,
        signal?: AbortSignal
    ): Promise<JsonValue>;
}

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        agentExecution: AgentExecutionService;
    }
}

export function apply(ctx: Context): void
{
    const active = new Map<Agent, Execution>();
    const lifetime = new AbortController();

    ctx.on("agent/inbox/claimed", ({ agent, message, turn }) =>
    {
        active.get(agent)?.claim(message.id, turn);
    });

    ctx.on("agent/inbox/discarded", ({ agent, message }) =>
    {
        const execution = active.get(agent);

        if (execution && execution.messageId === message.id)
            execution.fail(new Error("Input was discarded"));
    });

    ctx.on("agent/turn-stopping", ({ agent, turn, signal }) =>
    {
        if (!signal.aborted)
            active.get(agent)?.remind(turn);
    });

    ctx.on("agent/error", ({ agent, error }) =>
    {
        active.get(agent)?.fail(new Error(errorChain(error)));
    });

    ctx.on("agent/disposed", ({ agent }) =>
    {
        active.get(agent)?.fail(new Error("Agent was disposed"));
    });

    ctx.on("session/event", (session, event) =>
    {
        if (event.seq < session.firstLiveSeq || event.type !== "turn/end")
            return;

        const agent = ctx.agents.get(session.id);

        if (agent && agent.session === session)
            active.get(agent)?.end(event.data.turn, event.data.reason.kind);
    });

    const service: AgentExecutionService = 
    {
        async run(agent, input, outputSchema, signal)
        {
            const cancellation = signal
                ? AbortSignal.any([signal, lifetime.signal])
                : lifetime.signal;

            cancellation.throwIfAborted();

            if (ctx.agents.get(agent.id) !== agent)
                throw new Error("Agent is no longer live");

            if (
                active.has(agent) ||
                agent.status !== "idle" ||
                agent.inbox.nextTurn.length ||
                agent.inbox.nextStep.length
            )
                throw new Error("Agent must be idle with an empty inbox");

            const execution = new Execution(agent, input, cancellation);
            active.set(agent, execution);

            try
            {
                return await execution.run(outputSchema);
            }
            finally
            {
                active.delete(agent);
            }
        }
    };

    ctx.effect(() => () => lifetime.abort());
    ctx.provide("agentExecution", service);
}
