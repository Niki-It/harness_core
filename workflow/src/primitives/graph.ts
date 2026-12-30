import type { InputPort } from "./block.ts";
import { Runtime } from "./runtime.ts";
import { Broadcast, IfBlock, MapBlock, NodeBlock, Router, SinkBlock, Trigger }
     from "./standard.ts";

export class Graph<C>
{
    public readonly context: C;
    private readonly runtime: Runtime<C>;

    constructor(context: C, signal?: AbortSignal)
    {
        this.context = context;
        this.runtime = new Runtime<C>(context, signal);
    }

    public run<I>(port: InputPort<C, I>, input: NoInfer<I>): Promise<void>
    {
        return this.runtime.run(port, input);
    }

    public trigger<I>(): Trigger<C, I>
    {
        return new Trigger<C, I>();
    }

    public node<I>(): NodeBlock<C, I>
    {
        return new NodeBlock<C, I>();
    }

    public map<I, O>(transform: (ctx: C, input: I) => O): MapBlock<C, I, O>
    {
        return new MapBlock(transform);
    }

    public sink<I>(consume: (ctx: C, input: I) => void): SinkBlock<C, I>
    {
        return new SinkBlock(consume);
    }

    public if<I>(test: (ctx: C, input: I) => boolean): IfBlock<C, I>
    {
        return new IfBlock(test);
    }

    public broadcast<I, P extends string>(names: readonly P[]): Broadcast<C, I, P>
    {
        return new Broadcast<C, I, P>(names);
    }

    public router<I, P extends string>(
        names: readonly P[],
        select: (ctx: C, input: I) => P
    ): Router<C, I, P>
    {
        return new Router<C, I, P>(names, select);
    }
}
