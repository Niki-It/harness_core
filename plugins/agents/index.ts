import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-agent";
import type {} from "../rpc/index.ts";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { randomUUID } from "node:crypto";

export const name = "agent-commands";
export const inject = ["agents", "rpc"];

interface CreateAgentRequest
{
    prompt: string;
}

interface CreateAgentResponse
{
    response: string;
}

async function agent_create(
    ctx: Context,
    request: CreateAgentRequest,
    signal: AbortSignal
): Promise<CreateAgentResponse>
{
    if (
        typeof request !== "object" ||
        request === null ||
        typeof request.prompt !== "string" ||
        !request.prompt.trim()
    )
    {
        throw new Error("Expected a non-empty prompt");
    }

    signal.throwIfAborted();

    const handle = await ctx.agents.create({
        sessionId: SessionId(randomUUID()),
        meta: { cwd: process.cwd() },
        agentOptions: {
            provider: process.env.CORE_PROVIDER || "polza",
            model: process.env.CORE_MODEL || "openai/gpt-6-luna"
        },
        signal
    });

    const { agent } = handle;
    let unsubscribe: (() => void) | undefined;
    let reason = "";
    let response = "";

    function cancel(): void
    {
        try
        {
            agent.cancel({ kind: "hook", reason: "RPC request cancelled" });
        }
        catch (error)
        {
            ctx.logger.warn(error instanceof Error ? error : new Error(String(error)));
        }
    }

    try
    {
        signal.addEventListener("abort", cancel, { once: true });
        signal.throwIfAborted();

        unsubscribe = ctx.on("session/event", (session, event) =>
        {
            if (session !== agent.session)
            {
                return;
            }

            if (event.type === "turn/end")
            {
                reason = event.data.reason.kind;
            }

            if (event.type === "assistant/message")
            {
                response = event.data.message.content
                    .flatMap(block => block.type === "text" ? [block.text] : [])
                    .join("");
            }
        });

        agent.followup(createUserMessage({
            content: [{ type: "text", text: request.prompt }],
            source: { kind: "user" }
        }));

        await agent.whenIdle();
        signal.throwIfAborted();

        if (reason !== "completed")
        {
            throw new Error(`Turn ended: ${reason || "no terminal event"}`);
        }

        if (!response.trim())
        {
            throw new Error("Turn returned no text");
        }

        return { response };
    }
    finally
    {
        signal.removeEventListener("abort", cancel);
        unsubscribe?.();
        await handle.dispose();
    }
}

export function apply(ctx: Context): void
{
    ctx.effect(() => ctx.rpc.register<CreateAgentRequest, CreateAgentResponse>(
        "agent_create",
        (request, signal) => agent_create(ctx, request, signal)
    ));
}
