import type { Context } from "@deepseek-ai/cordis";
import type { StepInfo } from "./types.ts";
import { readSessionId } from "./session.ts";
import type {} from "./contract.ts";

export async function history_steps(
    ctx: Context,
    request: unknown,
    signal: AbortSignal
): Promise<StepInfo[]>
{
    const id = readSessionId(request);
    if (ctx.sessionOwnership.get(id) !== "standalone")
        throw new Error(`Session not found: ${id}`);

    const steps = await ctx.agentHistory.steps(id, signal);
    if (!steps) throw new Error(`Session not found: ${id}`);
    return steps;
}
