import type { WorkflowContext } from "./runtime.ts";

export type InputPort<TContext extends WorkflowContext<TContext>, TInput> = {
    readonly block: {
        readonly handle: (
            ctx: TContext,
            input: TInput
        ) => object | Promise<object>;
        readonly outputs: Readonly<Record<string, OutputPort<TContext, any>>>;
    };
};

export type OutputPort<TContext extends WorkflowContext<TContext>, TOutput> = {
    target?: InputPort<TContext, TOutput>;
};

export abstract class Block<
    TContext extends WorkflowContext<TContext>,
    TInput,
    TOutputs extends object
>
{
    // The input port retains a reference to its owning block.
    public readonly input: InputPort<TContext, TInput> = { block: this };

    public readonly outputs: {
        [K in keyof TOutputs]: OutputPort<TContext, TOutputs[K]>;
    };

    constructor(outputNames: readonly (keyof TOutputs)[])
    {
        // Generic output types are erased at runtime, so names are supplied explicitly.
        this.outputs = Object.fromEntries(
            outputNames.map(name => [name, {}])
        ) as typeof this.outputs;
    }

    public abstract handle(
        ctx: TContext,
        input: TInput
    ): Partial<TOutputs> | Promise<Partial<TOutputs>>;
}

// Infer the message type from the source; check the target against it.
export function link<TContext extends WorkflowContext<TContext>, T>(
    source: OutputPort<TContext, T>,
    target: InputPort<NoInfer<TContext>, NoInfer<T>>
): void
{
    if (source.target)
    {
        throw new Error("Output already linked");
    }

    source.target = target;
}

export function unlink<TContext extends WorkflowContext<TContext>, T>(
    source: OutputPort<TContext, T>
): void
{
    delete source.target;
}
