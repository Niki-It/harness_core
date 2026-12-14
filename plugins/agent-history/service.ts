import type { Context } from "@deepseek-ai/cordis";
import type { SessionId } from "@deepseek-ai/dsh-session";
import type { StepDetails, StepInfo } from "./api.ts";
import { readHistorySession } from "./session.ts";
import { readStepDetails, readStepInfos } from "./steps.ts";

// Trusted in-process service. RPC adapters are responsible for authorization.
export interface AgentHistory
{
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
