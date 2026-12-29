import type { Context } from "@deepseek-ai/cordis";
import type {} from "../agents-lifecycle/index.ts";
import type { AgentsAPI } from "../agents-lifecycle/api.ts";
import type { RpcService } from "./server.ts";

export function bindAgentLifecycle(ctx: Context, rpc: RpcService): void
{
    const service = ctx.agentLifecycle;

    ctx.effect(() => rpc.register("agent_create" satisfies keyof AgentsAPI, service.create));
    ctx.effect(() => rpc.register("agent_list" satisfies keyof AgentsAPI, service.list));
    ctx.effect(() => rpc.register("agent_get" satisfies keyof AgentsAPI, service.get));
    ctx.effect(() => rpc.register("agent_send" satisfies keyof AgentsAPI, service.send));
    ctx.effect(() => rpc.register("agent_dispose" satisfies keyof AgentsAPI, service.dispose));
    ctx.effect(() => rpc.register("agent_restore" satisfies keyof AgentsAPI, service.restore));

    ctx.on("agent-lifecycle/status", data =>
    {
        void rpc.emit("agent_status", data).catch(error => ctx.logger.warn(error));
    });

    ctx.on("agent-lifecycle/message", data =>
    {
        void rpc.emit("agent_message", data).catch(error => ctx.logger.warn(error));
    });
}
