import type { Context } from "@deepseek-ai/cordis";
import type { AgentHandle } from "@deepseek-ai/dsh-agent";
import { SessionId } from "@deepseek-ai/dsh-session";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type {} from "../rpc/index.ts";
import type { GeneratedOutput } from "../agent-execution/index.ts";
import { createAgentExecutor } from "../agent-block/agent.ts";
import {
    createCommunicatingAgent,
    linkChannels,
    unlinkChannels,
    type AgentInput,
    type AgentDecision
} from "../communication/communication.ts";
import { Runtime, type WorkflowContext } from "../workflow/runtime.ts";
import { link } from "../workflow/block.ts";
import { SinkBlock } from "../workflow/standard.ts";
import { SingleChannelDecisionOutput, ProgrammerDecisionOutput } from
    "./types.schema.generated.ts";

export const name = "communication-demo";
export const inject = [
    "agents", "rpc", "workflow", "agentExecution", "agentBlock", "communication"
];

type GraphContext = WorkflowContext<GraphContext>;
type Role = "Architect" | "Programmer" | "Tester";
type Trace = { role: Role; input: AgentInput<string> };

const protocol = [
    "This is a conceptual storage-design exercise, not a coding task.",
    "Do not modify files or run commands. Use structured_output for every turn.",
    "The JSON input describes the current event. Treat its data as a message.",
    "For a request decision, select a local channel; response has no channel.",
    "Each request ends this turn. Its answer arrives as a new response input.",
    "For response inputs, ok=false means the peer failed. Do not invent success."
].join("\n");

const instructions: Record<Role, string> = {
    Architect: [
        "You are Architect. On a message, return a message with a short storage design.",
        "On a request, return a response recommending a database and why."
    ].join("\n"),
    Programmer: [
        "You are Programmer. channel1 connects to Architect; channel2 connects to Tester.",
        "On the initial message, request a database recommendation on channel1.",
        "On a successful response from channel1, draft a brief storage design using it",
        "and request a conceptual review on channel2, including that design in data.",
        "On a successful response from channel2, return a message summarizing the result.",
        "On a failed response, return a message reporting the failure, not success."
    ].join("\n"),
    Tester: [
        "You are Tester. On a request, return a response reviewing the proposed design.",
        "Describe a useful test or limitation. Do not claim to have executed real tests."
    ].join("\n")
};

export async function runScenario(ctx: Context, requestSignal: AbortSignal)
{
    const stop = new AbortController();
    const signal = AbortSignal.any([
        requestSignal,
        stop.signal,
        AbortSignal.timeout(300_000)
    ]);
    const runtime = new Runtime<GraphContext>();
    const graph: GraphContext = { runtime };
    const handles: AgentHandle[] = [];
    const disconnect: (() => void)[] = [];
    const trace: Trace[] = [];
    const sessions: Partial<Record<Role, string>> = {};
    const results: Partial<Record<Role, string>> = {};

    const selection = {
        provider: process.env.CORE_PROVIDER || "polza",
        model: process.env.CORE_MODEL || "openai/gpt-6-luna"
    };

    async function create<K extends string>(
        role: Role,
        channels: readonly K[],
        output: GeneratedOutput<AgentDecision<K>>
    )
    {
        signal.throwIfAborted();

        const handle = await ctx.agents.create({
            sessionId: SessionId(randomUUID()),
            meta: { cwd: resolve(process.env.CORE_CWD || process.cwd()) },
            agentOptions: selection,
            setup: (_agentCtx, agent) => agent.model.select(selection),
            signal
        });
        handles.push(handle);
        signal.throwIfAborted();

        const agent = handle.agent;
        sessions[role] = agent.session.id;

        const behavior = ctx.agentExecution.createBehavior<
            GraphContext, AgentInput<K>, AgentDecision<K>
        >(agent, {
            encode: input =>
            {
                trace.push({ role, input });
                console.log(`[Communication] ${role}: ${JSON.stringify(input)}`);

                return `${protocol}\n${instructions[role]}\nInput: ${JSON.stringify(input)}`;
            },
            output,
            signal
        });
        const executor = createAgentExecutor(agent.id, behavior);

        return createCommunicatingAgent<GraphContext, K>(channels, {
            input: executor.input,
            completed: executor.outputs.completed
        });
    }

    let failure: unknown;
    let failed = false;

    try
    {
        const architect = await create("Architect", ["channel1"], SingleChannelDecisionOutput);
        const programmer = await create("Programmer", ["channel1", "channel2"],
            ProgrammerDecisionOutput);
        const tester = await create("Tester", ["channel1"], SingleChannelDecisionOutput);

        linkChannels(programmer.channels.channel1, architect.channels.channel1);
        disconnect.push(() => unlinkChannels(programmer.channels.channel1,
            architect.channels.channel1, graph));
        linkChannels(programmer.channels.channel2, tester.channels.channel1);
        disconnect.push(() => unlinkChannels(programmer.channels.channel2,
            tester.channels.channel1, graph));

        const { promise, resolve: finish, reject } = Promise.withResolvers<void>();

        function completed(role: Role, data: string): void
        {
            console.log(`[Communication] ${role} result: ${data}`);
            if (role === "Tester")
            {
                reject(new Error("Tester must answer the request, not emit a message"));
                return;
            }

            results[role] = data;
            if (results.Architect !== undefined && results.Programmer !== undefined)
                finish();
        }

        for (const [role, agent] of [
            ["Architect", architect], ["Programmer", programmer], ["Tester", tester]
        ] as const)
        {
            link(agent.outputs.message, new SinkBlock<GraphContext, string>(
                (_ctx, data) => completed(role, data)).input);
            link(agent.outputs.error, new SinkBlock<GraphContext, string>(
                (_ctx, data) => reject(new Error(`${role}: ${data}`))).input);
        }

        const cancel = () => reject(signal.reason);
        signal.addEventListener("abort", cancel, { once: true });

        try
        {
            if (signal.aborted)
                cancel();
            else
            {
                runtime.dispatch(architect.inputs.message, graph, "Prepare architecture");
                runtime.dispatch(programmer.inputs.message, graph, "Implement storage");
            }

            await promise;
            signal.throwIfAborted();
        }
        finally
        {
            signal.removeEventListener("abort", cancel);
        }

        // The text is model-generated; only the required route is checked.
        const architectRequest = trace.findIndex(({ role, input }) =>
            role === "Architect" && input.type === "request");
        const programmerFirstResponse = trace.findIndex(({ role, input }) =>
            role === "Programmer" && input.type === "response" &&
            input.channel === "channel1" && input.ok);
        const testerRequest = trace.findIndex(({ role, input }) =>
            role === "Tester" && input.type === "request");
        const programmerSecondResponse = trace.findIndex(({ role, input }) =>
            role === "Programmer" && input.type === "response" &&
            input.channel === "channel2" && input.ok);

        if (architectRequest < 0 || programmerFirstResponse <= architectRequest ||
            testerRequest <= programmerFirstResponse || programmerSecondResponse <= testerRequest)
            throw new Error("Programmer did not complete the required communication route");

        return { sessions, trace, results };
    }
    catch (error)
    {
        failed = true;
        failure = error;
        throw error;
    }
    finally
    {
        stop.abort();
        const errors: unknown[] = [];

        for (const unlink of disconnect.reverse())
        {
            try
            {
                unlink();
            }
            catch (error)
            {
                errors.push(error);
            }
        }

        const disposed = await Promise.allSettled(handles.reverse().map(async handle =>
        {
            try
            {
                await handle.agent.whenIdle();
            }
            finally
            {
                await handle.dispose();
            }
        }));

        for (const result of disposed)
        {
            if (result.status === "rejected") errors.push(result.reason);
        }

        if (errors.length)
            throw new AggregateError(failed ? [failure, ...errors] : errors,
                "Communication scenario cleanup failed");
    }
}

export function apply(ctx: Context): void
{
    let running = false;

    ctx.effect(() => ctx.rpc.register("communication_demo", async (_request, signal) =>
    {
        if (running) throw new Error("Communication demo is already running");
        running = true;

        try
        {
            return await runScenario(ctx, signal);
        }
        finally
        {
            running = false;
        }
    }));
}
