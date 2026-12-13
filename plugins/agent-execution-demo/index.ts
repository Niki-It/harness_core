import type { Context } from "@deepseek-ai/cordis";
import { SessionId } from "@deepseek-ai/dsh-session";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";
import type {} from "../rpc/index.ts";
import type {} from "../agent-execution/index.ts";

export const name = "agent-execution-demo";
export const inject = ["agentExecution", "agents", "rpc"];

const output = z.strictObject({ answer: z.number() });
type Answer = z.infer<typeof output>;
type Task = { task: string };

export function apply(ctx: Context): void
{
    let running = false;

    ctx.effect(() => ctx.rpc.register("behavior_demo", async (_request, signal) =>
    {
        if (running) throw new Error("Demo is already running");
        running = true;

        try
        {
            const selection = {
                provider: process.env.CORE_PROVIDER || "polza",
                model: process.env.CORE_MODEL || "openai/gpt-6-luna"
            };
            const handle = await ctx.agents.create({
                sessionId: SessionId(randomUUID()),
                meta: { cwd: resolve(process.env.CORE_CWD || process.cwd()) },
                agentOptions: selection,
                setup: (_agentCtx, agent) => agent.model.select(selection),
                signal
            });

            try
            {
                const agent = handle.agent;
                const behavior = ctx.agentExecution.createBehavior<Context, Task, Answer>(
                    agent,
                    {
                        encode: input => input.task,
                        output,
                        signal
                    }
                );

                const result = await behavior(ctx, {
                    task: "Сколько будет 15 + 27?"
                });

                const next = await behavior(ctx, {
                    task: "Прибавь 8 к предыдущему ответу."
                });

                if (result.answer !== 42 || next.answer !== 50)
                    throw new Error(`Unexpected answers: ${JSON.stringify([result, next])}`);

                return { sessionId: agent.session.id, result, next };
            }
            finally
            {
                await handle.dispose();
            }
        }
        finally
        {
            running = false;
        }
    }));
}
