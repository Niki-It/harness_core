import type { WorkflowContext } from "../workflow/runtime.ts";
import { Block } from "../workflow/block.ts";

export type AgentCompletion<I, O> = {
    type: "completed";
    agentId: string;
    input: I;
} & (
    | { ok: true; value: O }
    | { ok: false; error: string }
);

export type AgentBehavior<C, I, O> = (ctx: C, input: I) => O | Promise<O>;

// A plain agent executes one turn and preserves its input for correlation.
export class AgentBlock<C extends WorkflowContext<C>, I, O>
    extends Block<C, I, { completed: AgentCompletion<I, O> }>
{
    private readonly agentId: string;
    private readonly behavior: AgentBehavior<C, I, O>;

    constructor(agentId: string, behavior: AgentBehavior<C, I, O>)
    {
        super(["completed"]);

        this.agentId = agentId;
        this.behavior = behavior;
    }

    public async handle(ctx: C, input: I): Promise<{ completed: AgentCompletion<I, O> }>
    {
        try
        {
            const value = await this.behavior(ctx, input);

            return {
                completed: {
                    type: "completed",
                    agentId: this.agentId,
                    input,
                    ok: true,
                    value
                }
            };
        }
        catch (error)
        {
            return {
                completed: {
                    type: "completed",
                    agentId: this.agentId,
                    input,
                    ok: false,
                    error: error instanceof Error ? error.message : String(error)
                }
            };
        }
    }
}

// A caller can invalidate an invocation before its actual execution starts.
export type AgentInvocation<I> = {
    readonly input: I;
    readonly canStart: () => boolean;
};

// Adapt a behavior to the guarded invocation contract.
export function createAgentExecutor<C extends WorkflowContext<C>, I, O>(
    agentId: string,
    behavior: AgentBehavior<C, I, O>
): AgentBlock<C, AgentInvocation<I>, O>
{
    return new AgentBlock(agentId, (ctx: C, invocation: AgentInvocation<I>) =>
    {
        if (!invocation.canStart())
            throw new Error("Invocation expired before execution");

        return behavior(ctx, invocation.input);
    });
}
