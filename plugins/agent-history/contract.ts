import type {} from "@deepseek-ai/cordis";
import type { SessionId } from "@deepseek-ai/dsh-session";
import type {
    HistoryMessage,
    HistorySessionRequest,
    HistoryStepRequest,
    SessionInfo,
    StepDetails,
    StepInfo
} from "./types.ts";

export interface AgentHistory
{
    listSessions(
        request: { tag?: string } | undefined,
        signal: AbortSignal
    ): Promise<SessionInfo[]>;
    listMessages(request: HistorySessionRequest, signal: AbortSignal): Promise<HistoryMessage[]>;
    listSteps(request: HistorySessionRequest, signal: AbortSignal): Promise<StepInfo[]>;
    getStep(request: HistoryStepRequest, signal: AbortSignal): Promise<StepDetails>;

    // Trusted in-process reads.
    steps(id: SessionId, signal: AbortSignal): Promise<StepInfo[] | undefined>;
    step(id: SessionId, stepId: string, signal: AbortSignal): Promise<StepDetails | undefined>;
    onStep(listener: (step: StepInfo) => void): () => void;
}

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        agentHistory: AgentHistory;
    }
}
