export interface CreateAgentRequest
{
    prompt: string;
}

export interface CreateAgentResponse
{
    response: string;
}

export interface AgentsAPI
{
    agent_create(request: CreateAgentRequest): Promise<CreateAgentResponse>;
}
