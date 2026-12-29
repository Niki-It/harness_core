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
