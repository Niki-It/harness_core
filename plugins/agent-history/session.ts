import type {} from "../session-metadata/index.ts";
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-session-persistence";
import type {} from "@deepseek-ai/dsh-session-query";
import type {
    SessionEvent,
    SessionHeader,
    SessionId,
    SessionLogOffset
} from "@deepseek-ai/dsh-session";
import { validateObject, validateSessionId } from "../../utils/validation.ts";

export interface HistorySnapshot
{
    header: SessionHeader;
    events: readonly SessionEvent[];
    running: boolean;
}

export interface StoredSnapshot extends HistorySnapshot
{
    inheritedEventCount: SessionLogOffset;
}

export function readSessionId(request: unknown): SessionId
{
    return validateSessionId(validateObject(request, "sessionId").sessionId, "sessionId");
}

export async function readStoredSession(
    ctx: Context,
    id: SessionId,
    signal: AbortSignal
): Promise<StoredSnapshot>
{
    const handle = await ctx.sessionPersistence.open(id, "read", { signal });

    try
    {
        const { events } = await handle.read(undefined, undefined, { signal });
        signal.throwIfAborted();

        return {
            header: handle.header,
            inheritedEventCount: handle.inheritedEventCount,
            events,
            running: false
        };
    }
    finally
    {
        await handle.close();
    }
}

export async function readSession(
    ctx: Context,
    id: SessionId,
    signal: AbortSignal
): Promise<HistorySnapshot>
{
    signal.throwIfAborted();

    if (!ctx.sessionMetadata.has(id))
        throw new Error(`Session not found: ${id}`);

    return readHistorySession(ctx, id, signal);
}

// Internal read-side API. Callers must authorize the session before reading.
export async function readHistorySession(
    ctx: Context,
    id: SessionId,
    signal: AbortSignal
): Promise<HistorySnapshot>
{
    signal.throwIfAborted();

    // Cold reads keep the real durable tail, without synthetic recovery events.
    if (!ctx.sessions.get(id))
    {
        const stored = await readStoredSession(ctx, id, signal);

        if (!ctx.sessions.get(id))
            return stored;
    }

    const observation = await ctx.sessionQuery.observeSession(id, {
        signal,
        projectionMode: "none"
    });

    try
    {
        signal.throwIfAborted();

        if (observation.source === "live")
        {
            // The observation fixes the live cut; reading agent.status later could race with it.
            return { header: observation.header, events: observation.events, running: true };
        }
    }
    finally
    {
        observation[Symbol.dispose]();
    }

    // The agent was detached while resolving the observation.
    return readStoredSession(ctx, id, signal);
}
