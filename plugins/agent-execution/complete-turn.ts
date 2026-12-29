import type { Agent } from "@deepseek-ai/dsh-agent";
import {
    assertObjectJsonSchema,
    ToolArgsError,
    validateJsonSchemaValue,
    type JsonSchemaNode,
    type ToolExecutionToken
} from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "./json-value.ts";

export class CompleteTurn
{
    private pending?: { token: ToolExecutionToken; value: JsonValue };
    private readonly cleanup: Array<() => void> = [];

    public value: JsonValue | undefined;

    public register(agent: Agent, outputSchema: JsonSchemaNode): void
    {
        const ctx = agent.ctx;
        const parameters = {
            type: "object" as const,
            properties: { value: structuredClone(outputSchema) },
            required: ["value"],
            additionalProperties: false as const
        };

        assertObjectJsonSchema(parameters);

        this.cleanup.push(ctx.tools.register({
            name: "complete_turn",
            description: "Submit the final result of this turn in the value field.",
            parameters,
            output: {
                schema: {
                    type: "object",
                    properties: { accepted: { type: "boolean", const: true } },
                    required: ["accepted"],
                    additionalProperties: false
                },
                render: () => [{ type: "text", text: "Result accepted." }]
            },
            execute: async (args, exec) =>
            {
                if (exec.agent !== agent || exec.parent !== undefined)
                    throw new Error("Only direct calls from this agent are supported");

                if (this.pending || this.value !== undefined)
                    throw new Error("A result has already been submitted");

                const violations = validateJsonSchemaValue(parameters, args);

                if (violations.length)
                    throw new ToolArgsError(violations);

                exec.signal.throwIfAborted();

                const { value } = args as { value: JsonValue };
                this.pending = { token: exec.token, value };
                exec.concludeTurn();

                return { accepted: true };
            }
        }));

        // The executor can wrap the call context. Its token stays the same.
        this.cleanup.push(ctx.on("tools/result", (exec, result) =>
        {
            const pending = this.pending;

            if (!pending || pending.token !== exec.token)
                return;

            this.pending = undefined;

            if (!result.isError && result.concludesTurn)
                this.value = pending.value;
        }));

        this.cleanup.push(ctx.tools.guard(exec =>
        {
            if (exec.agent === agent && (this.pending || this.value !== undefined))
                return "A final result has already been submitted.";

            return undefined;
        }));

        this.cleanup.push(ctx.systemPrompt.section({
            name: "agent-execution:complete-turn",
            order: ctx.systemPrompt.getSectionOrder("STRUCTURED_OUTPUT"),
            text: "Finish this turn by calling complete_turn exactly once. " +
                "A plain text answer does not complete the task."
        }));
    }

    public dispose(): void
    {
        for (const unregister of this.cleanup.reverse())
            unregister();

        this.cleanup.length = 0;
    }
}
