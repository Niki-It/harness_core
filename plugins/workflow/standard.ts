import type { WorkflowContext } from "./runtime.ts";
import { Block } from "./block.ts";

export class NodeBlock<C extends WorkflowContext<C>, I>
    extends Block<C, I, { output: I }>
{
    constructor()
    {
        super(["output"]);
    }

    public handle(ctx: C, input: I): { output: I }
    {
        return { output: input };
    }
}

// A Trigger uses the same forwarding behavior as a NodeBlock.
export class Trigger<C extends WorkflowContext<C>, I> extends NodeBlock<C, I>
{
}

export class IfBlock<C extends WorkflowContext<C>, I> extends Block<C, I, {
    true: I;
    false: I
}>
{
    private readonly condition: (ctx: C, input: I) => boolean;

    constructor(condition: (ctx: C, input: I) => boolean)
    {
        super(["true", "false"]);

        this.condition = condition;
    }

    public handle(ctx: C, input: I): Partial<{
        true: I;
        false: I
    }>
    {
        return this.condition(ctx, input) ? { true: input } : { false: input };
    }
}

export class Broadcast<C extends WorkflowContext<C>, I, P extends string>
    extends Block<C, I, Record<P, I>>
{
    private readonly names: readonly P[];

    constructor(names: readonly P[])
    {
        super(names);

        this.names = [...names];
    }

    public handle(ctx: C, input: I): Partial<Record<P, I>>
    {
        // All outputs receive the same payload, without cloning it.
        return Object.fromEntries(
            this.names.map(name => [name, input])
        ) as Partial<Record<P, I>>;
    }
}

// Chooses exactly one output, without changing the message.
export class Router<C extends WorkflowContext<C>, I, P extends string>
    extends Block<C, I, Record<P, I>>
{
    private readonly select: (ctx: C, input: I) => P;

    constructor(
        names: readonly P[],
        select: (ctx: C, input: I) => P
    )
    {
        super(names);

        this.select = select;
    }

    public handle(ctx: C, input: I): Partial<Record<P, I>>
    {
        const name = this.select(ctx, input);

        if (!Object.hasOwn(this.outputs, name))
        {
            throw new Error(`Unknown route: ${name}`);
        }

        return { [name]: input } as Partial<Record<P, I>>;
    }
}

// Converts data, without choosing a route.
export class MapBlock<C extends WorkflowContext<C>, I, O>
    extends Block<C, I, { output: O }>
{
    private readonly map: (ctx: C, input: I) => O;

    constructor(map: (ctx: C, input: I) => O)
    {
        super(["output"]);

        this.map = map;
    }

    public handle(ctx: C, input: I): { output: O }
    {
        return { output: this.map(ctx, input) };
    }
}

// Terminates a graph branch and passes its payload to a callback.
export class SinkBlock<C extends WorkflowContext<C>, I> extends Block<C, I, {}>
{
    private readonly consume: (ctx: C, input: I) => void;

    constructor(consume: (ctx: C, input: I) => void)
    {
        super([]);

        this.consume = consume;
    }

    public handle(ctx: C, input: I): {}
    {
        this.consume(ctx, input);

        return {};
    }
}
