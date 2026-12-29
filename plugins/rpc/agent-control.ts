import type { Context } from "@deepseek-ai/cordis";
import type {} from "../agent-control/index.ts";
import type { RpcService } from "./server.ts";

export function bindAgentControl(ctx: Context, rpc: RpcService): void
{
    const service = ctx.agentControl;

    ctx.effect(() => rpc.register("agent_pause", service.pause));
    ctx.effect(() => rpc.register("agent_step", service.step));
    ctx.effect(() => rpc.register("agent_continue", service.resume));
    ctx.effect(() => rpc.register("agent_soft_stop", service.softStop));
    ctx.effect(() => rpc.register("agent_force_stop", service.forceStop));
    ctx.effect(() => rpc.register("agent_control_get", service.get));

    ctx.on("agent-control/status", data =>
    {
        void rpc.emit("agent_control_status", data).catch(error => ctx.logger.warn(error));
    });
}
