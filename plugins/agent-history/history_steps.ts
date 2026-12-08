import type { Context } from "@deepseek-ai/cordis";
import type { StepInfo } from "./api.ts";
import { readSession, readSessionId } from "./session.ts";
import { readStepInfos } from "./steps.ts";

export async function history_steps(
    ctx: Context,
    request: unknown,
    signal: AbortSignal
): Promise<StepInfo[]>
{
    const snapshot = await readSession(ctx, readSessionId(request), signal);
    return readStepInfos(snapshot, signal);
}
