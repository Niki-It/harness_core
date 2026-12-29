import type { Context } from "@deepseek-ai/cordis";
import { startServer } from "./server.ts";
import { bindAgentLifecycle } from "./agents-lifecycle.ts";
import { bindAgentExecution } from "./agent-execution.ts";
import { bindAgentControl } from "./agent-control.ts";
import { bindAgentHistory } from "./agent-history.ts";

export type { RpcHandler, RpcService } from "./server.ts";

export const name = "rpc";
export const inject = ["agents", "agentExecution", "agentLifecycle", "agentControl", "agentHistory"];

export async function apply(ctx: Context): Promise<void>
{
    const rpc = await startServer(ctx);

    bindAgentLifecycle(ctx, rpc);
    bindAgentExecution(ctx, rpc);
    bindAgentControl(ctx, rpc);
    bindAgentHistory(ctx, rpc);

    ctx.provide("rpc", rpc);
}
