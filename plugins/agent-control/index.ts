import type { Context } from "@deepseek-ai/cordis";
import type { Agent, PreStepDecision } from "@deepseek-ai/dsh-agent";
import type {} from "../session-metadata/index.ts";
import { validateObject, validateSessionId } from "../../utils/validation.ts";
import type {
    AgentControlInfo,
    AgentControlRequest
} from "./types.ts";
import { createExecutionGate } from "./execution-gate.ts";
import type { ExecutionGate } from "./execution-gate.ts";

export const name = "agent-control";
export const inject = ["agents", "sessionMetadata"];

declare module "@deepseek-ai/cordis"
{
    interface Events
    {
        "agent-control/status"(data: AgentControlInfo): void;
    }

    interface Context
    {
        agentControl: AgentControl;
    }
}

export interface AgentControl
{
    pause(request: AgentControlRequest, signal: AbortSignal): AgentControlInfo;
    step(request: AgentControlRequest, signal: AbortSignal): AgentControlInfo;
    resume(request: AgentControlRequest, signal: AbortSignal): AgentControlInfo;
    softStop(request: AgentControlRequest, signal: AbortSignal): AgentControlInfo;
    forceStop(request: AgentControlRequest, signal: AbortSignal): AgentControlInfo;
    get(request: AgentControlRequest, signal: AbortSignal): AgentControlInfo;
}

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
        if (closed || !ctx.sessionMetadata.has(data.agentId))
            return;

        try
        {
            ctx.emit("agent-control/status", data);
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

        if (closed)
            throw new Error("Agent Control is disposed");

        const agent = ctx.agents.get(id);

        if (!agent || !ctx.sessionMetadata.has(id))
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

    // Install the global hook before exposing the control service.
    ctx.on("agent/pre-step", async ({ agent, signal }, next): Promise<PreStepDecision> =>
    {
        const decision = await next();
        signal.throwIfAborted();

        const gate = gates.get(agent);

        if (!gate)
            return decision;

        if (decision.kind === "reject")
        {
            gate.stopAtBoundary();
            signal.throwIfAborted();

            return decision;
        }

        if (!(await gate.admit(signal)))
            return { kind: "reject" };

        // A stop can arrive while a released hook is resuming.
        gate.stopAtBoundary();
        signal.throwIfAborted();

        return decision;
    });

    ctx.on("agent/created", ({ agent }) =>
    {
        if (ctx.sessionMetadata.has(agent.id))
            gateFor(agent);

        return undefined;
    });

    ctx.on("agent/turn-stopping", ({ agent }) =>
    {
        gates.get(agent)?.stopAtBoundary();
    });

    ctx.on("session/event", (session, event) =>
    {
        if (event.type !== "step/end" && event.type !== "turn/end")
            return;

        if (event.seq < session.firstLiveSeq)
            return;

        const agent = ctx.agents.get(session.id);

        if (!agent || agent.session !== session)
            return;

        const gate = gates.get(agent);

        if (!gate)
            return;

        if (event.type === "turn/end")
            gate.turnEnded();

        if (gate.status() === "stopping")
        {
            // Never mutate the inbox from inside Session.append publication.
            // Cancel after the finished step, or catch a late stop at turn/end.
            queueMicrotask(() =>
            {
                if (closed || gates.get(agent) !== gate)
                    return;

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
        if (status !== "idle")
            return;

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

        for (const gate of gates.values())
            gate.dispose();

        gates.clear();
    });

    const service: AgentControl =
    {
        pause: (request, signal) => execute(request, signal, gate => gate.pause()),
        step: (request, signal) => execute(request, signal, gate => gate.step()),
        resume: (request, signal) => execute(request, signal, gate => gate.resume()),
        softStop: (request, signal) => execute(request, signal, softStop),
        forceStop: (request, signal) =>
            execute(request, signal, (gate, agent) =>
                gate.stop(true, agent.status === "running")),
        get: (request, signal) => execute(request, signal)
    };

    ctx.provide("agentControl", service);
}
