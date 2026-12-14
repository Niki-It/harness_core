import type { Context } from "@deepseek-ai/cordis";
import type { Agent, PreStepDecision } from "@deepseek-ai/dsh-agent";
import type {} from "../rpc/index.ts";
import type {} from "../session-ownership/index.ts";
import { validateObject, validateSessionId } from "../../utils/validation.ts";
import type {
    AgentControlAPI,
    AgentControlEvents,
    AgentControlInfo,
    AgentControlRequest
} from "./api.ts";
import { createExecutionGate } from "./execution-gate.ts";
import type { ExecutionGate } from "./execution-gate.ts";

export const name = "agent-control";
export const inject = ["agents", "rpc", "sessionOwnership"];

export function apply(ctx: Context): void
{
    const gates = new Map<Agent, ExecutionGate>();
    let closed = false;

    function report(error: unknown): void
    {
        ctx.logger.warn(error instanceof Error ? error : new Error(String(error)));
    }

    function publish(data: AgentControlInfo): void
    {
        if (closed || ctx.sessionOwnership.get(data.agentId) !== "standalone") return;

        try
        {
            void ctx.rpc.emit("agent_control_status" satisfies keyof AgentControlEvents, data).catch(report);
        }
        catch (error)
        {
            report(error);
        }
    }

    function gateFor(agent: Agent): ExecutionGate
    {
        let gate = gates.get(agent);

        if (!gate)
        {
            gate = createExecutionGate(
                status => publish({ agentId: agent.id, status }),
                () => agent.cancel({ kind: "user" })
            );
            gates.set(agent, gate);
        }

        return gate;
    }

    function getAgent(request: unknown, signal: AbortSignal): Agent
    {
        const input = validateObject(request, "agentId");
        const id = validateSessionId(input.agentId, "agentId");

        signal.throwIfAborted();
        if (closed) throw new Error("Agent Control is disposed");

        const agent = ctx.agents.get(id);
        if (!agent || ctx.sessionOwnership.get(id) !== "standalone")
            throw new Error(`Agent not found: ${id}`);

        return agent;
    }

    function execute(
        request: unknown,
        signal: AbortSignal,
        action?: (gate: ExecutionGate, agent: Agent) => void
    ): AgentControlInfo
    {
        const agent = getAgent(request, signal);
        const gate = gateFor(agent);

        action?.(gate, agent);
        return { agentId: agent.id, status: gate.status() };
    }

    function softStop(gate: ExecutionGate, agent: Agent): void
    {
        const running = agent.status === "running";
        if (!running)
        {
            gate.stop(false, false);
            return;
        }

        // The native fold tells us whether a Step has actually started.
        const boundary = ctx.agents.turnBoundaryOf(agent.session);
        const last = boundary.lastStepBoundary;
        const insideStep = boundary.openTurnStartSeq !== null &&
            last?.kind === "start" && last.seq >= boundary.openTurnStartSeq;

        gate.stop(false, true, !insideStep);
    }

    // Register the global hook before exposing RPC, not after create/resume returns.
    ctx.on("agent/pre-step", async ({ agent, signal }, next): Promise<PreStepDecision> =>
    {
        const decision = await next();
        signal.throwIfAborted();

        const gate = gates.get(agent);
        if (!gate) return decision;

        if (decision.kind === "reject")
        {
            gate.stopAtBoundary();
            signal.throwIfAborted();
            return decision;
        }

        if (!(await gate.admit(signal))) return { kind: "reject" };

        // A stop can arrive while a released hook is resuming.
        gate.stopAtBoundary();
        signal.throwIfAborted();
        return decision;
    });

    ctx.on("agent/created", ({ agent }) =>
    {
        if (ctx.sessionOwnership.get(agent.id) === "standalone") gateFor(agent);
        return undefined;
    });

    ctx.on("agent/turn-stopping", ({ agent }) =>
    {
        gates.get(agent)?.stopAtBoundary();
    });

    ctx.on("session/event", (session, event) =>
    {
        if (event.type !== "step/end" && event.type !== "turn/end") return;
        if (event.seq < session.firstLiveSeq) return;

        const agent = ctx.agents.get(session.id);
        if (!agent || agent.session !== session) return;

        const gate = gates.get(agent);
        if (!gate) return;

        if (event.type === "turn/end") gate.turnEnded();

        if (gate.status() === "stopping")
        {
            // Never mutate the inbox from inside Session.append publication.
            // Cancel after the finished step, or catch a late stop at turn/end.
            queueMicrotask(() =>
            {
                if (closed || gates.get(agent) !== gate) return;

                try
                {
                    gate.stopAtBoundary();
                }
                catch (error)
                {
                    report(error);
                }
            });
        }
    });

    ctx.on("agent/status", ({ agent, status }) =>
    {
        if (status !== "idle") return;

        try
        {
            gates.get(agent)?.activityEnded();
        }
        catch (error)
        {
            report(error);
        }
    });

    ctx.on("agent/disposed", ({ agent }) =>
    {
        gates.get(agent)?.dispose();
        gates.delete(agent);
    });

    ctx.effect(() => () =>
    {
        closed = true;
        for (const gate of gates.values()) gate.dispose();
        gates.clear();
    });

    ctx.effect(() => ctx.rpc.register<AgentControlRequest, AgentControlInfo>(
        "agent_pause" satisfies keyof AgentControlAPI,
        (request, signal) => execute(request, signal, gate => gate.pause())
    ));
    ctx.effect(() => ctx.rpc.register<AgentControlRequest, AgentControlInfo>(
        "agent_step" satisfies keyof AgentControlAPI,
        (request, signal) => execute(request, signal, gate => gate.step())
    ));
    ctx.effect(() => ctx.rpc.register<AgentControlRequest, AgentControlInfo>(
        "agent_continue" satisfies keyof AgentControlAPI,
        (request, signal) => execute(request, signal, gate => gate.resume())
    ));
    ctx.effect(() => ctx.rpc.register<AgentControlRequest, AgentControlInfo>(
        "agent_soft_stop" satisfies keyof AgentControlAPI,
        (request, signal) => execute(request, signal, softStop)
    ));
    ctx.effect(() => ctx.rpc.register<AgentControlRequest, AgentControlInfo>(
        "agent_force_stop" satisfies keyof AgentControlAPI,
        (request, signal) => execute(request, signal, (gate, agent) => gate.stop(true, agent.status === "running"))
    ));
    ctx.effect(() => ctx.rpc.register<AgentControlRequest, AgentControlInfo>(
        "agent_control_get" satisfies keyof AgentControlAPI,
        (request, signal) => execute(request, signal)
    ));
}
