import type { Context } from "@deepseek-ai/cordis";

export const name = "board";
export const inject = ["workflow", "agentBlock", "communication"];

export * from "./board.ts";

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        board: true;
    }
}

export function apply(ctx: Context): void
{
    ctx.provide("board", true);
}
