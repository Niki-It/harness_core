import type { SessionEvent } from "@deepseek-ai/dsh-session";
export interface SessionMessage
{
    messageId: string;
    role: "user" | "assistant";
    content: string;
    timestamp: number;
}

export function readMessage(event: SessionEvent): SessionMessage | undefined
{
    if (event.type !== "user/message" && event.type !== "assistant/message")
        return;

    if (event.surfaceOp !== "append")
        return;

    if (event.type === "user/message" && event.data.source.kind !== "user")
        return;

    if (event.type === "assistant/message" && event.data.interrupted)
        return;

    const message = event.type === "user/message" ? event.data : event.data.message;
    const content = message.content
        .flatMap(block => block.type === "text" ? [block.text] : [])
        .join("");

    if (!content.trim())
        return;

    return {
        messageId: message.id,
        role: message.role,
        content,
        timestamp: event.time
    };
}
