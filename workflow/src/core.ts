import type { RpcClient } from "./rpc/client.ts";

export type JsonValue = 
    null 
    | boolean | number | string | JsonValue[] 
    | { [key: string]: JsonValue };

export interface ModelSelection
{
    provider: string;
    model: string;
}

export interface AgentInfo
{
    name: string;
    tag: string;
    toolTags: string[];
    agentId: string;
    sessionId: string;
    cwd: string;
    status: "idle" | "running";
    model: ModelSelection;
}

export interface CreateAgentRequest
{
    name?: string;
    toolTags?: string[];
    cwd: string;
    model?: ModelSelection;
    systemPrompt?: string;
}

export interface RunAgentRequest
{
    agentId: string;
    input: JsonValue;
    outputSchema: Record<string, JsonValue>;
}

export interface Agents
{
    create(request: CreateAgentRequest): Promise<AgentInfo>;
    run(request: RunAgentRequest): Promise<JsonValue>;
    dispose(request: { agentId: string }): Promise<{ disposed: true }>;
}

export interface Core
{
    readonly agents: Agents;
}

function isRecord(value: unknown): value is Record<string, unknown>
{
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

type AgentReply = Omit<AgentInfo, "toolTags"> & { tool_tags: string[] };

function isAgentInfo(value: unknown): value is AgentReply
{
    return isRecord(value) &&
        typeof value.name === "string" &&
        typeof value.tag === "string" &&
        Array.isArray(value.tool_tags) && value.tool_tags.every(item => typeof item === "string") 
        &&
        typeof value.agentId === "string" && !!value.agentId.trim() &&
        typeof value.sessionId === "string" && !!value.sessionId.trim() &&
        typeof value.cwd === "string" &&
        (value.status === "idle" || value.status === "running") &&
        isRecord(value.model) &&
        typeof value.model.provider === "string" &&
        typeof value.model.model === "string";
}

export function createCore(rpc: RpcClient, tag: string): Core
{
    return {
        agents: {
            async create({ cwd, model, systemPrompt, name, toolTags })
            {
                const result = await rpc.request("agent_create", {
                    cwd, model, systemPrompt, name, tag, tool_tags: toolTags
                });

                if (!isAgentInfo(result)) 
                    throw new Error("Invalid agent_create response");

                const { tool_tags, ...info } = result;
                return { ...info, toolTags: tool_tags };
            },

            async run({ agentId, input, outputSchema })
            {
                // Core checks complete_turn.value against the caller's schema.
                const result = await rpc
                    .request("agent_run", { agentId, input, outputSchema });

                if (result === undefined) 
                    throw new Error("Missing agent_run result");

                return result as JsonValue;
            },

            async dispose({ agentId })
            {
                const result = await rpc.request("agent_dispose", { agentId });
                
                if (!isRecord(result) || result.disposed !== true)
                    throw new Error("Invalid agent_dispose response");

                return { disposed: true };
            }
        }
    };
}
