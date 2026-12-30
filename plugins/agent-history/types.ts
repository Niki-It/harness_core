export interface SessionInfo
{
    name: string;
    tag: string;
    tool_tags: string[];
    sessionId: string;
    title: string;
    cwd: string;
    createdAt: number;
    updatedAt: number;
    model?: { provider: string; model: string };
}

export interface HistoryMessage
{
    messageId: string;
    role: "user" | "assistant";
    content: string;
    timestamp: number;
}

export type StepStatus = "running" | "completed" | "cancelled" | "failed";

export type ToolStatus = "running" | "completed" | "failed";

export interface ToolInfo
{
    callId: string;
    name: string;
    status: ToolStatus;
}

export interface StepInfo
{
    sessionId: string;
    turnId: string;
    stepId: string;
    description: string;
    status: StepStatus;
    toolCount: number;
    tools: ToolInfo[];
    startedAt: number;
    finishedAt?: number;
}

export type StepMessage = HistoryMessage;

export interface ToolExecution extends ToolInfo
{
    arguments: string;
    result?: unknown;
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
