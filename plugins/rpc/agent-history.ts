import type { Context } from "@deepseek-ai/cordis";
import type {} from "../agent-history/index.ts";
import type { HistoryAPI } from "../agent-history/api.ts";
import type { RpcService } from "./server.ts";

export function bindAgentHistory(ctx: Context, rpc: RpcService): void
{
    const service = ctx.agentHistory;

    ctx.effect(() => rpc.register("history_sessions" satisfies keyof HistoryAPI, service.listSessions));
    ctx.effect(() => rpc.register("history_messages" satisfies keyof HistoryAPI, service.listMessages));
    ctx.effect(() => rpc.register("history_steps" satisfies keyof HistoryAPI, service.listSteps));
    ctx.effect(() => rpc.register("history_step_get" satisfies keyof HistoryAPI, service.getStep));

    ctx.on("agent-history/step-updated", data =>
    {
        void rpc.emit("step_updated", data).catch(error => ctx.logger.warn(error));
    });

    ctx.on("agent-history/title-updated", data =>
    {
        void rpc.emit("session_title_updated", data).catch(error => ctx.logger.warn(error));
    });
}
