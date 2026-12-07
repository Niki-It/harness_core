export interface CreateAgentRequest
{
    prompt: string;
}

export interface CreateAgentResponse
{
    response: string;
}

export interface AgentStatusEvent
{
    agentId: string;
    status: "running" | "completed";
}

export interface AgentEvents
{
    agent_status: AgentStatusEvent;
}

export interface AgentsAPI
{
    agent_create(request: CreateAgentRequest): Promise<CreateAgentResponse>;

    on<K extends keyof AgentEvents>(
        event: K,
        handler: (data: AgentEvents[K]) => void
    ): () => void;
}
