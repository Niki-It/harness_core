import type { JsonSchemaNode } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "../agent-execution/index.ts";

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

export interface RunAgentRequest extends AgentRequest
{
    input: JsonValue;
    outputSchema: JsonSchemaNode;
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

export interface AgentEvents
{
    agent_status: AgentStatusEvent;
    agent_message: AgentMessageEvent;
}

export interface AgentsAPI
{
    agent_create(request: CreateAgentRequest): Promise<CreateAgentResponse>;
    agent_list(): Promise<AgentInfo[]>;
    agent_get(request: AgentRequest): Promise<AgentInfo>;
    agent_send(request: SendAgentRequest): Promise<SendAgentResponse>;
    agent_run(request: RunAgentRequest): Promise<JsonValue>;
    agent_dispose(request: AgentRequest): Promise<DisposeAgentResponse>;
    agent_restore(request: RestoreAgentRequest): Promise<AgentInfo>;

    on<K extends keyof AgentEvents>(
        event: K,
        handler: (data: AgentEvents[K]) => void
    ): () => void;
}
