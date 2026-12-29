import type { Agent } from "@deepseek-ai/dsh-agent";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import type { UserMessage } from "@deepseek-ai/dsh-session";
import type { JsonSchemaNode } from "@deepseek-ai/dsh-tools";
import { CompleteTurn } from "./complete-turn.ts";

export type JsonValue =
    | null
    | boolean
    | number
    | string
    | JsonValue[]
    | { [key: string]: JsonValue };

export class Execution
{
    private readonly agent: Agent;
    private readonly signal: AbortSignal;
    private readonly message: UserMessage;
    private readonly completion = new CompleteTurn();

    private turn?: number;
    private reason?: string;
    private failure?: Error;
    private reminded = false;

    constructor(agent: Agent, input: JsonValue, signal: AbortSignal)
    {
        this.agent = agent;
        this.signal = signal;

        const text = typeof input === "string" ? input : JSON.stringify(input);

        this.message = createUserMessage({
            content: [{ type: "text", text }],
            source: { kind: "user" }
        });
    }

    public get messageId(): string
    {
        return this.message.id;
    }

    public claim(messageId: string, turn: number): void
    {
        if (messageId === this.messageId)
            this.turn = turn;
    }

    public end(turn: number, reason: string): void
    {
        if (turn === this.turn)
            this.reason = reason;
    }

    public fail(error: Error): void
    {
        this.failure ??= error;
    }

    public remind(turn: number): void
    {
        if (
            turn !== this.turn ||
            this.reminded ||
            this.failure ||
            this.signal.aborted ||
            this.completion.value !== undefined
        )
            return;

        this.reminded = true;

        this.agent.steer(createUserMessage({
            content: [{ type: "text", text: "Finish this turn using complete_turn." }],
            source: { kind: "user" }
        }));
    }

    public async run(outputSchema: JsonSchemaNode): Promise<JsonValue>
    {
        const cancel = () =>
        {
            this.agent.cancel({ kind: "parent" });
        };

        try
        {
            this.completion.register(this.agent, outputSchema);
            this.signal.throwIfAborted();
            this.signal.addEventListener("abort", cancel, { once: true });

            this.agent.followup(this.message);
            await this.agent.whenIdle();

            this.signal.throwIfAborted();

            if (this.failure)
                throw this.failure;

            if (this.reason !== "completed")
                throw new Error(`Turn did not complete: ${this.reason ?? "missing turn/end"}`);

            if (this.completion.value === undefined)
                throw new Error("Turn ended without a confirmed complete_turn result");

            return this.completion.value;
        }
        finally
        {
            this.signal.removeEventListener("abort", cancel);
            this.completion.dispose();
        }
    }
}
