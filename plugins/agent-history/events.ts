import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-session-title";
import type {} from "../rpc/index.ts";
import type { HistoryEvents, StepInfo } from "./api.ts";
import { parseStep } from "./projections.ts";

function emit<K extends keyof HistoryEvents>(ctx: Context, event: K, data: HistoryEvents[K]): void
{
    try
    {
        void ctx.rpc.emit(event, data).catch(error => ctx.logger.warn(error));
    }
    catch (error)
    {
        ctx.logger.warn(error);
    }
}

export function subscribe(ctx: Context, onStep: (step: StepInfo) => void): void
{
    // The registry owns the incremental fold and emits only changed views.
    ctx.sessionProjections.onChanged((session, key, value, seq) =>
    {
        if (key !== "historyStep" || seq < session.firstLiveSeq) return;

        const step = parseStep(value);
        if (!step) return;

        onStep(step);
        if (ctx.sessionOwnership.get(session.id) === "standalone")
            emit(ctx, "step_updated" satisfies keyof HistoryEvents, step);
    });

    ctx.on("session/event", (session, event) =>
    {
        if (ctx.sessionOwnership.get(session.id) !== "standalone") return;
        if (event.seq < session.firstLiveSeq || event.type !== "session/title") return;

        emit(ctx, "session_title_updated" satisfies keyof HistoryEvents, {
            sessionId: session.id,
            title: event.data.title
        });
    });
}
