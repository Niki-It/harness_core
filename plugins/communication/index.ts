import type { Context } from "@deepseek-ai/cordis";

export const name = "communication";
export const inject = ["workflow", "agentBlock"];

export * from "./communication.ts";

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        communication: true;
    }
}

export function apply(ctx: Context): void
{
    ctx.provide("communication", true);
}
