import type { Context } from "@deepseek-ai/cordis";
import type {} from "../agents-lifecycle/index.ts";
import type { RpcService } from "./server.ts";

export function bindAgentLifecycle(ctx: Context, rpc: RpcService): void
{
    const service = ctx.agentLifecycle;

    ctx.effect(() => rpc.register("agent_create", service.create));
    ctx.effect(() => rpc.register("agent_list", service.list));
    ctx.effect(() => rpc.register("agent_get", service.get));
    ctx.effect(() => rpc.register("agent_send", service.send));
    ctx.effect(() => rpc.register("agent_dispose", service.dispose));
    ctx.effect(() => rpc.register("agent_restore", service.restore));

    ctx.on("agent-lifecycle/status", data =>
    {
        void rpc.emit("agent_status", data).catch(error => ctx.logger.warn(error));
    });

    ctx.on("agent-lifecycle/message", data =>
    {
        void rpc.emit("agent_message", data).catch(error => ctx.logger.warn(error));
    });
}
