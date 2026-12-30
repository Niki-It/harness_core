import type { Context } from "@deepseek-ai/cordis";
import type { HistoryMessage } from "./types.ts";
import { readMessage } from "./messages.ts";
import { readSession, readSessionId } from "./session.ts";

export async function history_messages(
    ctx: Context,
    request: unknown,
    signal: AbortSignal
): Promise<HistoryMessage[]>
{
    const { events } = await readSession(ctx, readSessionId(request), signal);
    const messages: HistoryMessage[] = [];

    for (const event of events)
    {
        signal.throwIfAborted();

        const message = readMessage(event);

        if (message)
            messages.push(message);
    }

    return messages;
}
