import type { Context } from "@deepseek-ai/cordis";

export const name = "workflow";

export * from "./block.ts";
export * from "./runtime.ts";
export * from "./composition.ts";
export * from "./standard.ts";

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        workflow: true;
    }
}

export function apply(ctx: Context): void
{
    ctx.provide("workflow", true);
}
