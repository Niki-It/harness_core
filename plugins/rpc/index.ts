import type { Context } from "@deepseek-ai/cordis";
import { startServer } from "./server.ts";
import { bindAgentLifecycle } from "./agents-lifecycle.ts";
import { bindAgentExecution } from "./agent-execution.ts";
import { bindAgentControl } from "./agent-control.ts";
import { bindAgentHistory } from "./agent-history.ts";
import { bindWorkflowStorage } from "./workflow-storage.ts";
import { bindWorkflowControl } from "./workflow-control.ts";

export type { RpcHandler, RpcService } from "./server.ts";

export const name = "rpc";

export async function apply(ctx: Context): Promise<void>
{
    const rpc = await startServer(ctx);

    // Each adapter owns its registrations for the lifetime of its dependencies.
    ctx.inject(["agentLifecycle"], child => bindAgentLifecycle(child, rpc));
    ctx.inject(["agentControl"], child => bindAgentControl(child, rpc));
    ctx.inject(["agentHistory"], child => bindAgentHistory(child, rpc));
    
    ctx.inject(["agents", "agentLifecycle", "agentExecution"], 
        child => bindAgentExecution(child, rpc));

    ctx.inject(["workflowStorage"], child => bindWorkflowStorage(child, rpc));
    ctx.inject(["workflowControl"], child => bindWorkflowControl(child, rpc));

    ctx.provide("rpc", rpc);
}
