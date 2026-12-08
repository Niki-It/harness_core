export interface SessionInfo
{
    sessionId: string;
    title: string;
    cwd: string;
    createdAt: number;
    updatedAt: number;
}

export interface HistoryMessage
{
    messageId: string;
    role: "user" | "assistant";
    content: string;
    timestamp: number;
}

export type StepStatus = "running" | "completed" | "cancelled" | "failed";

export interface StepInfo
{
    sessionId: string;
    turnId: string;
    stepId: string;
    description: string;
    status: StepStatus;
    toolCount: number;
    startedAt: number;
    finishedAt?: number;
}

export type StepMessage = HistoryMessage;

export interface ToolExecution
{
    callId: string;
    name: string;
    arguments: string;
    result?: unknown;
    status: "running" | "completed" | "failed";
    startedAt: number;
    finishedAt?: number;
}

export interface StepDetails extends StepInfo
{
    messages: StepMessage[];
    tools: ToolExecution[];
}

export interface HistorySessionRequest
{
    sessionId: string;
}

export interface HistoryStepRequest extends HistorySessionRequest
{
    stepId: string;
}

export interface SessionTitleEvent
{
    sessionId: string;
    title: string;
}

export interface HistoryEvents
{
    step_updated: StepInfo;
    session_title_updated: SessionTitleEvent;
}

export interface HistoryAPI
{
    history_sessions(): Promise<SessionInfo[]>;
    history_messages(request: HistorySessionRequest): Promise<HistoryMessage[]>;
    history_steps(request: HistorySessionRequest): Promise<StepInfo[]>;
    history_step_get(request: HistoryStepRequest): Promise<StepDetails>;

    on<K extends keyof HistoryEvents>(
        event: K,
        handler: (data: HistoryEvents[K]) => void
    ): () => void;
}
