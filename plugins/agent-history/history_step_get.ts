import type { Context } from "@deepseek-ai/cordis";
import { validateObject, validateSessionId, validateString } from "../../utils/validation.ts";
import type { StepDetails } from "./api.ts";
import { readSession } from "./session.ts";
import { readStepDetails } from "./steps.ts";

export async function history_step_get(
    ctx: Context,
    request: unknown,
    signal: AbortSignal
): Promise<StepDetails>
{
    const input = validateObject(request, "sessionId", "stepId");
    const sessionId = validateSessionId(input.sessionId, "sessionId");
    const stepId = validateString(input.stepId, "stepId");

    const snapshot = await readSession(ctx, sessionId, signal);
    const step = readStepDetails(snapshot, stepId, signal);

    if (!step)
    {
        throw new Error(`Step not found: ${stepId} in session ${sessionId}`);
    }

    return step;
}
