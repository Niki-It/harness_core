import type { InputPort } from "./block.ts";

export interface WorkflowContext<C extends WorkflowContext<C>>
{
    readonly runtime: Runtime<C>;
}

export class Runtime<TContext extends WorkflowContext<TContext>>
{
    public dispatch<TInput>(
        port: InputPort<TContext, TInput>,
        ctx: TContext,
        input: NoInfer<TInput>
    ): void
    {
        // Yield to the event loop between graph activations, even in a cycle.
        setImmediate(() =>
        {
            void this.execute(port, ctx, input);
        });
    }

    private async execute<TInput>(
        port: InputPort<TContext, TInput>,
        ctx: TContext,
        input: TInput
    ): Promise<void>
    {
        try
        {
            const block = port.block;
            const result = await block.handle(ctx, input);

            // Every returned field identifies an output port and its payload.
            for (const [name, data] of Object.entries(result))
            {
                if (!Object.hasOwn(block.outputs, name))
                {
                    throw new Error(`Unknown output: ${name}`);
                }

                const output = block.outputs[name];

                if (output?.target)
                {
                    this.dispatch(output.target, ctx, data);
                }
            }
        }
        catch (error)
        {
            console.error("Block execution failed:", error);
        }
    }
}
