export interface AgentControlRequest
{
    agentId: string;
}

export type ControlStatus =
    | "normal"
    | "pause_requested"
    | "paused"
    | "stepping"
    | "stopping";

export interface AgentControlInfo
{
    agentId: string;
    status: ControlStatus;
}

export interface AgentControlEvents
{
    agent_control_status: AgentControlInfo;
}

export interface AgentControlAPI
{
    agent_pause(request: AgentControlRequest): Promise<AgentControlInfo>;
    agent_step(request: AgentControlRequest): Promise<AgentControlInfo>;
    agent_continue(request: AgentControlRequest): Promise<AgentControlInfo>;
    agent_soft_stop(request: AgentControlRequest): Promise<AgentControlInfo>;
    agent_force_stop(request: AgentControlRequest): Promise<AgentControlInfo>;
    agent_control_get(request: AgentControlRequest): Promise<AgentControlInfo>;

    on<K extends keyof AgentControlEvents>(
        event: K,
        handler: (data: AgentControlEvents[K]) => void
    ): () => void;
}
