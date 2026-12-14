import type { Context } from "@deepseek-ai/cordis";
import type {} from "../rpc/index.ts";
import type {} from "../session-ownership/index.ts";
import type {
    HistoryAPI,
    HistoryMessage,
    HistorySessionRequest,
    HistoryStepRequest,
    SessionInfo,
    StepDetails,
    StepInfo
} from "./api.ts";
import { history_sessions } from "./history_sessions.ts";
import { history_messages } from "./history_messages.ts";
import { history_steps } from "./history_steps.ts";
import { history_step_get } from "./history_step_get.ts";
import { subscribe } from "./events.ts";
import { createAgentHistory } from "./service.ts";
import { registerProjections } from "./projections.ts";

export type { AgentHistory } from "./service.ts";

export const name = "agent-history";
export const inject = ["agents", "sessions", "sessionPersistence", "sessionTitle", "sessionQuery", "sessionProjections", "sessionProjectionCache", "rpc", "sessionOwnership"];

export async function apply(ctx: Context): Promise<void>
{
    await registerProjections(ctx);
    const history = createAgentHistory(ctx);
    subscribe(ctx, history.publish);
    ctx.provide("agentHistory", history.service);

    ctx.effect(() => ctx.rpc.register<undefined, SessionInfo[]>(
        "history_sessions" satisfies keyof HistoryAPI,
        (request, signal) => history_sessions(ctx, request, signal)
    ));
    ctx.effect(() => ctx.rpc.register<HistorySessionRequest, HistoryMessage[]>(
        "history_messages" satisfies keyof HistoryAPI,
        (request, signal) => history_messages(ctx, request, signal)
    ));
    ctx.effect(() => ctx.rpc.register<HistorySessionRequest, StepInfo[]>(
        "history_steps" satisfies keyof HistoryAPI,
        (request, signal) => history_steps(ctx, request, signal)
    ));
    ctx.effect(() => ctx.rpc.register<HistoryStepRequest, StepDetails>(
        "history_step_get" satisfies keyof HistoryAPI,
        (request, signal) => history_step_get(ctx, request, signal)
    ));
}
