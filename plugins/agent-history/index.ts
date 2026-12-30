import type { Context } from "@deepseek-ai/cordis";
import type {} from "../session-metadata/index.ts";
import { subscribe } from "./events.ts";
import { createAgentHistory } from "./service.ts";
import { registerProjections } from "./projections.ts";

export type { AgentHistory } from "./service.ts";

export const name = "agent-history";
export const inject = [
    "agents",
    "sessions",
    "sessionPersistence",
    "sessionTitle",
    "sessionQuery",
    "sessionProjections",
    "sessionProjectionCache",
    "sessionMetadata"
];

export async function apply(ctx: Context): Promise<void>
{
    await registerProjections(ctx);

    const history = createAgentHistory(ctx);
    subscribe(ctx, history.publish);
    ctx.provide("agentHistory", history.service);
}
