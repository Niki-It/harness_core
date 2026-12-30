import type { InputPort } from "./block.ts";

export class Runtime<C>
{
    private readonly context: C;
    private readonly signal?: AbortSignal;

    constructor(context: C, signal?: AbortSignal)
    {
        this.context = context;
        this.signal = signal;
    }

    public async run<I>(port: InputPort<C, I>, input: I): Promise<void>
    {
        // Each run tracks its own branches, even when the context is shared.
        const idle = Promise.withResolvers<void>();
        const errors: unknown[] = [];
        const { context, signal } = this;
        let pending = 0;

        function dispatch<T>(target: InputPort<C, T>, value: T): void
        {
            pending++;
            setImmediate(async () =>
            {
                try
                {
                    signal?.throwIfAborted();

                    const block = target.block;
                    const result = await block.handle(context, value);
                    signal?.throwIfAborted();

                    for (const [name, data] of Object.entries(result))
                    {
                        if (!Object.hasOwn(block.outputs, name))
                            throw new Error(`Unknown output: ${name}`);

                        const next = block.outputs[name].target;

                        if (next)
                            dispatch(next, data);
                    }
                }
                catch (error)
                {
                    errors.push(error);
                }
                finally
                {
                    if (--pending === 0)
                        idle.resolve();
                }
            });
        }

        signal?.throwIfAborted();
        dispatch(port, input);
        await idle.promise;
        signal?.throwIfAborted();

        if (errors.length === 1)
            throw errors[0];

        if (errors.length > 1)
            throw new AggregateError(errors, "Multiple workflow blocks failed");
    }
}
