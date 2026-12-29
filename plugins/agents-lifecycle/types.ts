export type AgentStatus = "idle" | "running";

export interface ModelSelection
{
    provider: string;
    model: string;
}

export interface AgentInfo
{
    agentId: string;
    sessionId: string;
    cwd: string;
    status: AgentStatus;
    model: ModelSelection;
}

export interface CreateAgentRequest
{
    cwd: string;
    model?: ModelSelection;
}

export type CreateAgentResponse = AgentInfo;

export interface AgentRequest
{
    agentId: string;
}

export interface SendAgentRequest extends AgentRequest
{
    prompt: string;
}

export interface SendAgentResponse
{
    accepted: true;
}

export interface DisposeAgentResponse
{
    disposed: true;
}

export interface RestoreAgentRequest
{
    sessionId: string;
}

export type AgentStatusEvent =
    | { type: "created"; agent: AgentInfo }
    | { type: "disposed"; agentId: string }
    | { type: "idle"; agentId: string }
    | { type: "running"; agentId: string }
    | { type: "error"; agentId: string; message: string };

export interface AgentMessageEvent
{
    agentId: string;
    sessionId: string;
    messageId: string;
    timestamp: number;
    role: "user" | "assistant";
    content: string;
}
