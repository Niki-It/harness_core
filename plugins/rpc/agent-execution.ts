import type { Context } from "@deepseek-ai/cordis";
import type {} from "../agents-lifecycle/index.ts";
import type { JsonSchemaNode } from "@deepseek-ai/dsh-tools";
import type { JsonValue } from "../agent-execution/index.ts";
import type { RpcService } from "./server.ts";
import { validateObject, validateSessionId } from "../../utils/validation.ts";

interface RunAgentRequest
{
    agentId: string;
    input: JsonValue;
    outputSchema: JsonSchemaNode;
}

export function bindAgentExecution(ctx: Context, rpc: RpcService): void
{
    function run(request: RunAgentRequest, signal: AbortSignal)
    {
        const params = validateObject(request, "agentId", "input", "outputSchema");
        const agentId = validateSessionId(params.agentId, "agentId");

        if (request.input === undefined)
            throw new Error("Missing input");

        // The execution service validates the schema when registering complete_turn.
        if (
            !request.outputSchema ||
            typeof request.outputSchema !== "object" ||
            Array.isArray(request.outputSchema)
        )
            throw new Error("Expected an outputSchema object");

        // Apply the same ownership and live handle checks as agent_get.
        ctx.agentLifecycle.get({ agentId }, signal);

        const agent = ctx.agents.get(agentId);

        if (!agent)
            throw new Error(`Agent not found: ${agentId}`);

        return ctx.agentExecution.run(agent, request.input, request.outputSchema, signal);
    }

    ctx.effect(() => rpc.register("agent_run", run));
}
