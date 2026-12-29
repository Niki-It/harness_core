import type { Context } from "@deepseek-ai/cordis";
import type { SessionId } from "@deepseek-ai/dsh-session";
import type { HistoryMessage, HistorySessionRequest, HistoryStepRequest, SessionInfo, StepDetails, StepInfo } from "./api.ts";
import { readHistorySession } from "./session.ts";
import { readStepDetails, readStepInfos } from "./steps.ts";

import { history_sessions } from "./history_sessions.ts";
import { history_messages } from "./history_messages.ts";
import { history_steps } from "./history_steps.ts";
import { history_step_get } from "./history_step_get.ts";

export interface AgentHistory
{
    listSessions(request: undefined, signal: AbortSignal): Promise<SessionInfo[]>;
    listMessages(request: HistorySessionRequest, signal: AbortSignal): Promise<HistoryMessage[]>;
    listSteps(request: HistorySessionRequest, signal: AbortSignal): Promise<StepInfo[]>;
    getStep(request: HistoryStepRequest, signal: AbortSignal): Promise<StepDetails>;

    // Trusted in-process reads.
    steps(id: SessionId, signal: AbortSignal): Promise<StepInfo[] | undefined>;
    step(id: SessionId, stepId: string, signal: AbortSignal): Promise<StepDetails | undefined>;
    onStep(listener: (step: StepInfo) => void): () => void;
}

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        agentHistory: AgentHistory;
    }
}

export function createAgentHistory(ctx: Context)
{
    const listeners = new Set<(step: StepInfo) => void>();

    async function read(id: SessionId, signal: AbortSignal)
    {
        try
        {
            return await readHistorySession(ctx, id, signal);
        }
        catch (error)
        {
            signal.throwIfAborted();
            // A board reserves its session ID before native creation. A failed
            // creation can legitimately leave no log. Do not mask read errors
            // for sessions which actually exist.
            const stored = await ctx.sessionPersistence.list({ signal });
            signal.throwIfAborted();
            if (ctx.sessions.get(id) || stored.some(item => item.header.id === id))
                throw error;
            return undefined;
        }
    }

    const service: AgentHistory = {
        listSessions: (request, signal) => history_sessions(ctx, request, signal),
        listMessages: (request, signal) => history_messages(ctx, request, signal),
        listSteps: (request, signal) => history_steps(ctx, request, signal),
        getStep: (request, signal) => history_step_get(ctx, request, signal),

        async steps(id, signal)
        {
            const snapshot = await read(id, signal);
            return snapshot && readStepInfos(snapshot, signal);
        },
        async step(id, stepId, signal)
        {
            const snapshot = await read(id, signal);
            return snapshot && readStepDetails(snapshot, stepId, signal);
        },
        onStep(listener)
        {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        }
    };

    function publish(step: StepInfo): void
    {
        for (const listener of listeners)
        {
            try
            {
                listener(step);
            }
            catch (error)
            {
                ctx.logger.warn(error);
            }
        }
    }

    return { service, publish };
}
