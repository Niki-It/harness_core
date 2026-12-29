import type { Context } from "@deepseek-ai/cordis";
import type {} from "../agent-history/index.ts";
import type { RpcService } from "./server.ts";

export function bindAgentHistory(ctx: Context, rpc: RpcService): void
{
    const service = ctx.agentHistory;

    ctx.effect(() => rpc.register("history_sessions", service.listSessions));
    ctx.effect(() => rpc.register("history_messages", service.listMessages));
    ctx.effect(() => rpc.register("history_steps", service.listSteps));
    ctx.effect(() => rpc.register("history_step_get", service.getStep));

    ctx.on("agent-history/step-updated", data =>
    {
        void rpc.emit("step_updated", data).catch(error => ctx.logger.warn(error));
    });

    ctx.on("agent-history/title-updated", data =>
    {
        void rpc.emit("session_title_updated", data).catch(error => ctx.logger.warn(error));
    });
}
