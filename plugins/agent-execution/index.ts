import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import { createUserMessage, errorChain } from "@deepseek-ai/dsh-llm";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import {
    assertObjectJsonSchema,
    ToolArgsError,
    validateJsonSchemaValue
} from "@deepseek-ai/dsh-tools";
import { z } from "zod";
import { runTurn, TurnCapture } from "./run-turn.ts";

export const name = "agent-execution";
export const inject = ["agents", "tools", "systemPrompt"];

const outputTool = "structured_output";

export type Behavior<C, I, O> = (ctx: C, input: I) => Promise<O>;

export interface BehaviorOptions<I, O>
{
    encode(input: I): string;
    output: z.ZodType<O>;
    signal?: AbortSignal;
}

export interface AgentExecutionService
{
    createBehavior<C, I, O>(
        agent: Agent,
        options: BehaviorOptions<I, O>
    ): Behavior<C, I, O>;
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
    const active = new Map<Agent, TurnCapture<unknown>>();
    const attached = new WeakSet<Agent>();
    const lifetime = new AbortController();

    ctx.on("agent/inbox/claimed", ({ agent, message, turn }) =>
    {
        active.get(agent)?.claim(message.id, turn);
    });

    ctx.on("agent/inbox/discarded", ({ agent, message }) =>
    {
        const capture = active.get(agent);
        if (capture?.messageId === message.id)
            capture.fail(new Error("Input was discarded"));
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
        if (event.seq < session.firstLiveSeq) return;

        const agent = ctx.agents.get(session.id);
        if (!agent || agent.session !== session) return;

        const capture = active.get(agent);
        if (!capture) return;

        if (event.type === "turn/start") capture.start(event.data.turn);
        if (event.type === "turn/end") capture.end(event.data.turn, event.data.reason.kind);
    });

    function createBehavior<C, I, O>(
        agent: Agent,
        options: BehaviorOptions<I, O>
    ): Behavior<C, I, O>
    {
        lifetime.signal.throwIfAborted();

        if (ctx.agents.get(agent.id) !== agent || agent.status !== "idle")
            throw new Error("Expected a live idle agent");
        if (attached.has(agent)) throw new Error("Agent already has a Behavior");

        // Zod generates the model-facing schema; the native tool checks its subset.
        const generated = z.toJSONSchema(options.output, { io: "input" });
        const { $schema: _dialect, ...schema } = generated;
        assertObjectJsonSchema(schema);

        const agentCtx = agent.ctx;
        attached.add(agent);

        agentCtx.tools.register({
            name: outputTool,
            description: "Return the final structured answer to the current input.",
            parameters: schema,
            output: {
                schema: {
                    type: "object",
                    properties: { recorded: { type: "boolean", const: true } },
                    required: ["recorded"],
                    additionalProperties: false
                },
                render: () => [{ type: "text", text: "Result accepted." }]
            },
            async execute(args: unknown, exec: ToolRunContext)
            {
                if (exec.agent !== agent || exec.parent !== undefined)
                    throw new Error("Only direct calls from this agent are supported");

                const capture = active.get(agent);
                if (!capture) throw new Error("No active Behavior");

                const violations = validateJsonSchemaValue(schema, args);
                if (violations.length) throw new ToolArgsError(violations);

                exec.signal.throwIfAborted();
                const value = options.output.parse(args);
                capture.stage(exec, value);
                exec.concludeTurn();

                return { recorded: true };
            }
        });

        agentCtx.systemPrompt.section({
            name: "agent-execution:output",
            order: agentCtx.systemPrompt.getSectionOrder("STRUCTURED_OUTPUT"),
            text: "Complete each task by calling structured_output with the required arguments. " +
                "Do not finish with a plain text answer."
        });

        agentCtx.tools.guard(() => active.get(agent)?.isCaptured()
            ? "Structured result already accepted for this Turn."
            : undefined);

        agentCtx.on("tools/result", (exec, result) =>
        {
            if (exec.name === outputTool && exec.agent === agent)
                active.get(agent)?.confirm(exec, result.isError);
        });

        return async (_ctx, input) =>
        {
            const signal = options.signal
                ? AbortSignal.any([options.signal, lifetime.signal])
                : lifetime.signal;

            signal.throwIfAborted();
            if (ctx.agents.get(agent.id) !== agent) throw new Error("Agent is no longer live");

            const message = createUserMessage({
                content: [{ type: "text", text: options.encode(input) }],
                source: { kind: "user" }
            });
            const capture = new TurnCapture<O>(message.id);

            return runTurn(agent, message, capture, active, signal);
        };
    }

    ctx.effect(() => () => lifetime.abort());

    const service: AgentExecutionService = { createBehavior };
    ctx.provide("agentExecution", service);
}
