import type { Context } from "@deepseek-ai/cordis";
import type { SessionHeader, SessionId } from "@deepseek-ai/dsh-session";
import type { SessionPersistenceSnapshot } from "@deepseek-ai/dsh-session-persistence";
import type { ProjectionSnapshot } from "@deepseek-ai/dsh-session-projection";
import type {} from "@deepseek-ai/dsh-session-projection-cache";
import { validateObject } from "../../utils/validation.ts";
import type { SessionInfo } from "./types.ts";
import { readStoredSession } from "./session.ts";

const keys = ["title", "historyCatalog"] as const;

function info(header: SessionHeader, snapshot: ProjectionSnapshot): SessionInfo
{
    const metadata = snapshot.values.historyCatalog;

    return {
        sessionId: header.id,
        title: snapshot.values.title || metadata?.fallbackTitle || "New chat",
        cwd: header.cwd ?? "",
        createdAt: header.createdAt,
        updatedAt: metadata?.updatedAt ?? header.createdAt,
        ...(metadata?.model ? { model: metadata.model } : {})
    };
}

async function summarize(
    ctx: Context,
    id: SessionId,
    stored: SessionPersistenceSnapshot | undefined,
    signal: AbortSignal
): Promise<SessionInfo>
{
    const live = ctx.sessions.get(id);
    if (live) return info(live.header, ctx.sessionProjections.snapshot(live, keys));

    if (stored)
    {
        const cached = ctx.sessionProjectionCache.cachedSnapshot(stored.header, keys);

        // The JSONL backend does not expose a cheap event count; its native cached view is a hint.
        if (cached && cached.values.historyCatalog && Object.hasOwn(cached.values, "title") &&
            (stored.eventCount === undefined || cached.asOfSeq === stored.eventCount - 1))
        {
            return info(stored.header, cached);
        }
    }

    const snapshot = await readStoredSession(ctx, id, signal);
    signal.throwIfAborted();
    const current = ctx.sessions.get(id);
    if (current) return info(current.header, ctx.sessionProjections.snapshot(current, keys));

    // Fill the native durable cache only from the actual stored log.
    return info(snapshot.header, ctx.sessionProjectionCache.coldSnapshot(
        snapshot.header, snapshot.inheritedEventCount, snapshot.events
    ));
}

export async function history_sessions(ctx: Context, request: unknown, signal: AbortSignal): Promise<SessionInfo[]>
{
    if (request !== undefined && request !== null) validateObject(request);
    signal.throwIfAborted();

    const stored = new Map((await ctx.sessionPersistence.list({ signal })).map(item => [item.header.id, item]));
    const ids = new Set(stored.keys());
    for (const session of ctx.sessions.list()) ids.add(session.id);

    const result: SessionInfo[] = [];
    for (const id of ids)
    {
        signal.throwIfAborted();
        if (ctx.sessionOwnership.get(id) !== "standalone") continue;
        result.push(await summarize(ctx, id, stored.get(id), signal));
    }

    signal.throwIfAborted();
    return result.sort((a, b) => b.updatedAt - a.updatedAt || a.sessionId.localeCompare(b.sessionId));
}
