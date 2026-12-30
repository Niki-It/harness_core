import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-session-title";
import type { SessionTitleEvent, StepInfo } from "./types.ts";
import { parseStep } from "./projections.ts";

declare module "@deepseek-ai/cordis"
{
    interface Events
    {
        "agent-history/step-updated"(data: StepInfo): void;
        "agent-history/title-updated"(data: SessionTitleEvent): void;
    }
}

export function subscribe(ctx: Context, onStep: (step: StepInfo) => void): void
{
    // The registry owns the incremental fold and emits only changed views.
    ctx.sessionProjections.onChanged((session, key, value, seq) =>
    {
        if (key !== "historyStep" || seq < session.firstLiveSeq)
            return;

        const step = parseStep(value);

        if (!step)
            return;

        onStep(step);

        if (ctx.sessionMetadata.has(session.id))
            ctx.emit("agent-history/step-updated", step);
    });

    ctx.on("session/event", (session, event) =>
    {
        if (!ctx.sessionMetadata.has(session.id))
            return;

        if (event.seq < session.firstLiveSeq || event.type !== "session/title")
            return;

        ctx.emit("agent-history/title-updated", {
            sessionId: session.id,
            title: event.data.title
        });
    });
}
