import type { Context } from "@deepseek-ai/cordis";

export const name = "agent-block";
export const inject = ["workflow"];

export * from "./agent.ts";

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        agentBlock: true;
    }
}

export function apply(ctx: Context): void
{
    ctx.provide("agentBlock", true);
}
