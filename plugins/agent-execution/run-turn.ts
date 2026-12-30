import type { Agent } from "@deepseek-ai/dsh-agent";
import type { UserMessage } from "@deepseek-ai/dsh-session";

// One receipt-to-idle interval, owned by a single caller.
export class TurnCapture<O>
{
    public readonly messageId: string;

    private turn?: number;
    private opened?: number;
    private ended?: string;
    private failure?: Error;
    private staged?: { execution: object; value: O };
    private captured?: { value: O };

    constructor(messageId: string)
    {
        this.messageId = messageId;
    }

    public start(turn: number): void
    {
        if (this.opened !== undefined)
            this.fail(new Error("Unexpected additional Turn"));

        this.opened = turn;
    }

    public claim(id: string, turn: number): void
    {
        if (id !== this.messageId)
            return;

        if (this.opened !== turn || this.turn !== undefined)
            this.fail(new Error("Unexpected message claim"));
        else
            this.turn = turn;
    }

    public end(turn: number, reason: string): void
    {
        if (turn !== this.turn || this.ended !== undefined)
            this.fail(new Error(`Unexpected Turn ending: ${reason}`));
        else
            this.ended = reason;
    }

    public fail(error: Error): void
    {
        this.failure ??= error;
    }

    public stage(execution: object, value: O): void
    {
        if (
            this.failure ||
            this.turn === undefined ||
            this.ended !== undefined ||
            this.staged ||
            this.captured
        )
        {
            throw new Error("Structured output is not available for this execution");
        }

        this.staged = { execution, value };
    }

    public confirm(execution: object, isError: boolean): void
    {
        if (this.staged?.execution !== execution)
            return;

        const { value } = this.staged;
        this.staged = undefined;

        if (!isError)
            this.captured = { value };
    }

    public isCaptured(): boolean
    {
        return this.captured !== undefined;
    }

    public result(): O
    {
        if (this.failure)
            throw this.failure;

        if (this.turn === undefined)
            throw new Error("Message was not claimed");

        if (this.ended !== "completed")
            throw new Error(`Turn did not complete: ${this.ended ?? "missing turn/end"}`);

        if (!this.captured)
            throw new Error("Turn completed without structured output");

        return this.captured.value;
    }
}

export async function runTurn<O>(
    agent: Agent,
    message: UserMessage,
    capture: TurnCapture<O>,
    active: Map<Agent, TurnCapture<unknown>>,
    signal: AbortSignal
): Promise<O>
{
    signal.throwIfAborted();

    if (
        active.has(agent) ||
        agent.status !== "idle" ||
        agent.inbox.nextTurn.length ||
        agent.inbox.nextStep.length
    )
    {
        throw new Error("Agent must be idle with an empty inbox");
    }

    active.set(agent, capture);

    let cancelError: unknown;
    const cancel = () =>
    {
        try
        {
            agent.cancel({ kind: "parent" });
        }
        catch (error)
        {
            cancelError = error;
        }
    };

    signal.addEventListener("abort", cancel, { once: true });

    try
    {
        signal.throwIfAborted();

        try
        {
            agent.followup(message);
            await agent.whenIdle();
        }
        catch (error)
        {
            cancel();
            await agent.whenIdle();

            if (cancelError !== undefined)
                throw new AggregateError([error, cancelError], "Turn cleanup failed");

            throw error;
        }

        if (cancelError !== undefined)
            throw cancelError;

        signal.throwIfAborted();

        return capture.result();
    }
    finally
    {
        signal.removeEventListener("abort", cancel);
        active.delete(agent);
    }
}
