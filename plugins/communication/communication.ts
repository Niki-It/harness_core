import { randomUUID } from "node:crypto";
import { Block, link, unlink, type InputPort, type OutputPort } from "../workflow/block.ts";
import type { WorkflowContext } from "../workflow/runtime.ts";
import { Composition } from "../workflow/composition.ts";
import type { AgentCompletion, AgentInvocation } from "../agent-block/agent.ts";
import { MapBlock, Router, SinkBlock } from "../workflow/standard.ts";

export type Request = {
    requestId: string;
    connectionId: string;
    data: string
};

export type Response = {
    requestId: string;
    connectionId: string;
    data: string;
    ok: boolean
};

export type AgentInput<K extends string> =
    | {
        type: "message";
        data: string
    }
    | ({
        type: "request";
        channel: K
    } & Request)
    | ({
        type: "response";
        channel: K
    } & Response);

export type AgentDecision<K extends string, M = string> =
    | {
        type: "message";
        data: M
    }
    | {
        type: "request";
        channel: K;
        data: string
    }
    | {
        type: "response";
        data: string
    }
    | { type: "idle" };

type Invocation<K extends string> = AgentInvocation<AgentInput<K>>;
type ExecutionResult<K extends string, M> = AgentCompletion<Invocation<K>, AgentDecision<K, M>>;

// Only these ports are required; the executor can expose other ports as well.
export type ExecutorPorts<C extends WorkflowContext<C>, K extends string, M = string> = {
    input: InputPort<C, Invocation<K>>;
    completed: OutputPort<C, ExecutionResult<K, M>>;
};

// Return address of the original request, local to this composition.
type ReplyTo<K extends string> = {
    channel: K;
    requestId: string;
    connectionId: string;
};

type Turn<K extends string> = {
    input: AgentInput<K>;
    connections: ReadonlyMap<K, string | null>;
    replyTo?: ReplyTo<K>
};

// An outgoing request can itself be part of an incoming request.
type Pending<K extends string> = {
    channel: K;
    connectionId: string;
    replyTo?: ReplyTo<K>
};

type State<K extends string> = {
    busy: boolean;
    sequence: number;
    pending: Map<string, Pending<K>>;
    connections: Map<K, string | null>;
};

type QueueInput<K extends string> = AgentInput<K> | { type: "completed" } | {
    type: "closed";
    channel: K;
    connectionId: string;
};

// Undefined means an unknown channel; null means a disconnected channel.
function matches<K extends string>(state: State<K>, channel: K, id: string): boolean
{
    return state.connections.get(channel) === id;
}

// FIFO for one agent, not for the graph. Only this block changes busy.
class MessageQueue<C extends WorkflowContext<C>, K extends string>
    extends Block<C, QueueInput<K>, { turn: Turn<K> }>
{
    private readonly messages: Turn<K>[] = [];

    private readonly state: State<K>;

    constructor(state: State<K>)
    {
        super(["turn"]);

        this.state = state;
    }

    public handle(ctx: C, input: QueueInput<K>): Partial<{ turn: Turn<K> }>
    {
        const connections = new Map(this.state.connections);

        if (input.type === "completed")
        {
            this.state.busy = false;
        }
        else if (input.type === "closed")
        {
            // Keep the old identity in failure turns so they cannot target the replacement peer.
            connections.set(input.channel, input.connectionId);

            for (const [requestId, pending] of this.state.pending)
            {
                if (pending.channel !== input.channel
                    || pending.connectionId !== input.connectionId)
                    continue;

                this.state.pending.delete(requestId);
                this.messages.push({
                    connections,
                    input: {
                        type: "response",
                        channel: input.channel,
                        requestId,
                        connectionId: input.connectionId,
                        data: "Channel closed",
                        ok: false
                    },
                    ...(pending.replyTo ? { replyTo: pending.replyTo } : {})
                });
            }
        }
        else if (input.type === "response")
        {
            if (!matches(this.state, input.channel, input.connectionId))
                return {};

            const pending = this.state.pending.get(input.requestId);

            if (!pending || pending.channel !== input.channel
                || pending.connectionId !== input.connectionId)
                return {};

            this.state.pending.delete(input.requestId);
            this.messages.push({
                input,
                connections,
                ...(pending.replyTo ? { replyTo: pending.replyTo } : {})
            });
        }
        else if (input.type === "request")
        {
            if (!matches(this.state, input.channel, input.connectionId))
                return {};

            this.messages.push({
                input,
                connections,
                replyTo: {
                    channel: input.channel,
                    requestId: input.requestId,
                    connectionId: input.connectionId
                }
            });
        }
        else
        {
            this.messages.push({ input, connections });
        }

        if (this.state.busy)
            return {};

        let turn = this.messages.shift();

        // A queued request from a disconnected peer no longer needs execution.
        while (
            turn?.input.type === "request" &&
            !matches(this.state, turn.input.channel, turn.input.connectionId)
        )
            turn = this.messages.shift();

        if (!turn)
            return {};

        this.state.busy = true; // Reserve before returning to Runtime.

        return { turn };
    }
}

type Completed<K extends string, M> = { turn: Turn<K> } & (
    | {
        ok: true;
        decision: AgentDecision<K, M>
    }
    | {
        ok: false;
        error: string
    }
);

// Keep routing metadata local while an independent executor runs through ports.
class ExecuteTurn<C extends WorkflowContext<C>, K extends string, M>
    extends Block<C, Turn<K>, { completed: Completed<K, M> }>
{
    private waiting: {
        invocation: Invocation<K>;
        resolve: (result: ExecutionResult<K, M>) => void;
    } | undefined;

    private readonly executor: ExecutorPorts<C, K, M>;
    private readonly state: State<K>;

    constructor(executor: ExecutorPorts<C, K, M>, state: State<K>)
    {
        super(["completed"]);

        this.executor = executor;
        this.state = state;

        const sink = new SinkBlock<C, ExecutionResult<K, M>>((ctx, result) =>
        {
            // A late or duplicate completion must not release another turn.
            if (this.waiting?.invocation === result.input)
                this.waiting.resolve(result);
        });

        link(executor.completed, sink.input);
    }

    public async handle(ctx: C, turn: Turn<K>): Promise<{ completed: Completed<K, M> }>
    {
        const input = turn.input;
        const canStart = () => input.type !== "request"
            || matches(this.state, input.channel, input.connectionId);

        if (!canStart())
            return { completed: { turn, ok: true, decision: { type: "idle" } } };

        const invocation: Invocation<K> = { input, canStart };
        const { promise, resolve } = Promise.withResolvers<ExecutionResult<K, M>>();
        this.waiting = { invocation, resolve };

        try
        {
            ctx.runtime.dispatch(this.executor.input, ctx, invocation);
            const result = await promise;

            return {
                completed: result.ok
                    ? { turn, ok: true, decision: result.value }
                    : { turn, ok: false, error: result.error }
            };
        }
        catch (error)
        {
            return {
                completed: {
                    turn,
                    ok: false,
                    error: error instanceof Error ? error.message : String(error)
                }
            };
        }
        finally
        {
            this.waiting = undefined;
        }
    }
}

type Routed<K extends string, T> = {
    channel: K;
    packet: T
};

type ResultOutputs<K extends string, M> = {
    completed: { type: "completed" };
    request: Routed<K, Request>;
    response: Routed<K, Response>;
    message: M;
    error: string;
};

// Attaches the original return channel, allocates correlation IDs,
// and emits the queue release in the same result.
class ResultRouter<C extends WorkflowContext<C>, K extends string, M>
    extends Block<C, Completed<K, M>, ResultOutputs<K, M>>
{
    private readonly state: State<K>;

    constructor(state: State<K>)
    {
        super(["completed", "request", "response", "message", "error"]);

        this.state = state;
    }

    public handle(ctx: C, result: Completed<K, M>): Partial<ResultOutputs<K, M>>
    {
        const out: Partial<ResultOutputs<K, M>> = { completed: { type: "completed" } };
        const replyTo = result.turn.replyTo;
        const input = result.turn.input;

        if (
            input.type === "request" &&
            !matches(this.state, input.channel, input.connectionId)
        )
            return out;

        const fail = (data: string): Partial<ResultOutputs<K, M>> =>
        {
            out.error = data;

            if (replyTo && matches(this.state, replyTo.channel, replyTo.connectionId))
            {
                out.response = {
                    channel: replyTo.channel,
                    packet: {
                        requestId: replyTo.requestId,
                        connectionId: replyTo.connectionId,
                        data,
                        ok: false
                    }
                };
            }

            return out;
        };

        if (!result.ok)
            return fail(result.error);

        const decision = result.decision;

        switch (decision.type)
        {
            case "request":
            {
                if (!this.state.connections.has(decision.channel))
                    return fail("Unknown request channel");

                const connectionId = result.turn.connections.get(decision.channel);

                if (typeof connectionId !== "string"
                    || !matches(this.state, decision.channel, connectionId)
                )
                    return fail("Channel unavailable or replaced");

                const requestId = String(++this.state.sequence);

                // Preserve the outer request while this agent waits for a new answer.
                this.state.pending.set(
                    requestId,
                    replyTo
                        ? {
                            channel: decision.channel,
                            connectionId,
                            replyTo
                        }
                        : { channel: decision.channel, connectionId }
                );

                out.request = {
                    channel: decision.channel,
                    packet: {
                        requestId,
                        connectionId,
                        data: decision.data
                    }
                };

                break;
            }

            case "response":
                if (!replyTo)
                    return fail("No incoming request to answer");

                if (!matches(this.state, replyTo.channel, replyTo.connectionId))
                    break;

                out.response = {
                    channel: replyTo.channel,
                    packet: {
                        requestId: replyTo.requestId,
                        connectionId: replyTo.connectionId,
                        data: decision.data,
                        ok: true
                    }
                };

                break;

            case "message":
                if (replyTo)
                    return fail("An incoming request requires a response or a follow-up request");

                out.message = decision.data;

                break;

            case "idle":
                if (replyTo)
                    return fail("Incoming request left unanswered");

                break;
        }

        return out;
    }
}

const channelBinding = Symbol("channelBinding");

type ChannelBinding<C extends WorkflowContext<C>> = {
    readonly id: string | null;
    update: (id: string | null) => void;
    notifyClosed: (id: string, ctx: C) => void;
};

export type Channel<C extends WorkflowContext<C>> = Composition<
    {
        request: InputPort<C, Request>;
        response: InputPort<C, Response>
    },
    {
        request: OutputPort<C, Request>;
        response: OutputPort<C, Response>
    }
> & { [channelBinding]: ChannelBinding<C> };

export function createCommunicatingAgent<
    C extends WorkflowContext<C>,
    const K extends string,
    M = string
>(
    names: readonly K[],
    executor: ExecutorPorts<C, K, M>
)
{
    if (new Set(names).size !== names.length)
        throw new Error("Duplicate channel name");

    // Shared local state belongs to this agent composition, not the Runtime.
    const state: State<K> = {
        busy: false,
        sequence: 0,
        pending: new Map(),
        connections: new Map(names.map(name => [name, null]))
    };

    const queue = new MessageQueue<C, K>(state);
    const agent = new ExecuteTurn<C, K, M>(executor, state);
    const result = new ResultRouter<C, K, M>(state);

    const message = new MapBlock<C, string, AgentInput<K>>((ctx, data) => ({
        type: "message",
        data
    }));

    const requests = new Router<C, Routed<K, Request>, K>(
        names,
        (ctx, input) => input.channel
    );

    const responses = new Router<C, Routed<K, Response>, K>(
        names,
        (ctx, input) => input.channel
    );

    // Wire the execution loop, then connect the two outgoing routers.
    link(message.outputs.output, queue.input);
    link(queue.outputs.turn, agent.input);
    link(agent.outputs.completed, result.input);
    link(result.outputs.completed, queue.input);

    link(result.outputs.request, requests.input);
    link(result.outputs.response, responses.input);

    // Each channel tags incoming packets and strips that tag on outgoing packets.
    const channels = Object.fromEntries(names.map(name =>
    {
        const requestIn = new MapBlock<C, Request, AgentInput<K>>((ctx, packet) => ({
            ...packet,
            type: "request",
            channel: name
        }));

        const responseIn = new MapBlock<C, Response, AgentInput<K>>((ctx, packet) => ({
            ...packet,
            type: "response",
            channel: name
        }));

        const requestOut = new MapBlock<C, Routed<K, Request>, Request>(
            (ctx, input) => input.packet
        );
        const responseOut = new MapBlock<C, Routed<K, Response>, Response>(
            (ctx, input) => input.packet
        );

        link(requestIn.outputs.output, queue.input);
        link(responseIn.outputs.output, queue.input);

        link(requests.outputs[name], requestOut.input);
        link(responses.outputs[name], responseOut.input);

        const binding: ChannelBinding<C> = {
            get id()
            {
                return state.connections.get(name) ?? null;
            },
            update: id => state.connections.set(name, id),
            notifyClosed: (id, ctx) => ctx.runtime.dispatch(queue.input, ctx, {
                type: "closed",
                channel: name,
                connectionId: id
            })
        };

        const channel: Channel<C> = Object.assign(new Composition(
            {
                request: requestIn.input,
                response: responseIn.input
            },
            {
                request: requestOut.outputs.output,
                response: responseOut.outputs.output
            }
        ), { [channelBinding]: binding });

        return [name, channel];
    })) as Record<K, Channel<C>>;

    // Publish only the external ports; all links above remain internal.
    return Object.assign(
        new Composition(
            { message: message.input },
            {
                message: result.outputs.message,
                error: result.outputs.error
            }
        ),
        { channels }
    );
}

// Every connection owns four graph edges and one fresh identity.
export function linkChannels<C extends WorkflowContext<C>>(
    a: Channel<C>,
    b: Channel<NoInfer<C>>
): string
{
    const left = a[channelBinding];
    const right = b[channelBinding];

    if (
        a === b || left.id !== null || right.id !== null ||
        [
            a.outputs.request,
            a.outputs.response,
            b.outputs.request,
            b.outputs.response
        ].some(port => port.target)
    )
    {
        throw new Error("Channel already linked or linked to itself");
    }

    const id = randomUUID();

    link(a.outputs.request, b.inputs.request);
    link(b.outputs.response, a.inputs.response);

    link(b.outputs.request, a.inputs.request);
    link(a.outputs.response, b.inputs.response);

    left.update(id);
    right.update(id);

    return id;
}

export function unlinkChannels<C extends WorkflowContext<C>>(
    a: Channel<C>, b: Channel<NoInfer<C>>, ctx: C
): void
{
    const left = a[channelBinding];
    const right = b[channelBinding];
    const id = left.id;

    if (a === b || id === null || right.id !== id)
        throw new Error("Channels are not linked to each other");

    unlink(a.outputs.request);
    unlink(a.outputs.response);
    unlink(b.outputs.request);
    unlink(b.outputs.response);

    left.update(null);
    right.update(null);

    // Invalidate both endpoints before scheduling either notification.
    left.notifyClosed(id, ctx);
    right.notifyClosed(id, ctx);
}
