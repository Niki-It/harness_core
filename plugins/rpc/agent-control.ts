import type { Context } from "@deepseek-ai/cordis";
import type {} from "../agent-control/index.ts";
import type { AgentControlAPI } from "../agent-control/api.ts";
import type { RpcService } from "./server.ts";

export function bindAgentControl(ctx: Context, rpc: RpcService): void
{
    const service = ctx.agentControl;

    ctx.effect(() => rpc.register("agent_pause" satisfies keyof AgentControlAPI, service.pause));
    ctx.effect(() => rpc.register("agent_step" satisfies keyof AgentControlAPI, service.step));
    ctx.effect(() => rpc.register("agent_continue" satisfies keyof AgentControlAPI, service.resume));
    ctx.effect(() => rpc.register("agent_soft_stop" satisfies keyof AgentControlAPI, service.softStop));
    ctx.effect(() => rpc.register("agent_force_stop" satisfies keyof AgentControlAPI, service.forceStop));
    ctx.effect(() => rpc.register("agent_control_get" satisfies keyof AgentControlAPI, service.get));

    ctx.on("agent-control/status", data =>
    {
        void rpc.emit("agent_control_status", data).catch(error => ctx.logger.warn(error));
    });
}
