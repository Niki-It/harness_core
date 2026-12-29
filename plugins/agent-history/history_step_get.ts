import type { Context } from "@deepseek-ai/cordis";
import { validateObject, validateSessionId, validateString } from "../../utils/validation.ts";
import type { StepDetails } from "./types.ts";
import type {} from "./contract.ts";

export async function history_step_get(
    ctx: Context,
    request: unknown,
    signal: AbortSignal
): Promise<StepDetails>
{
    const input = validateObject(request, "sessionId", "stepId");
    const sessionId = validateSessionId(input.sessionId, "sessionId");
    const stepId = validateString(input.stepId, "stepId");

    if (ctx.sessionOwnership.get(sessionId) !== "standalone")
        throw new Error(`Session not found: ${sessionId}`);

    const step = await ctx.agentHistory.step(sessionId, stepId, signal);

    if (!step)
    {
        throw new Error(`Step not found: ${stepId} in session ${sessionId}`);
    }

    return step;
}
