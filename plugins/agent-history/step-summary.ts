import type { AssistantStreamRecord } from "@deepseek-ai/dsh-llm";
import type { SessionEvent } from "@deepseek-ai/dsh-session";
import type { StepInfo, StepStatus, ToolInfo, ToolStatus } from "./types.ts";
import { readMessage } from "./messages.ts";

export interface StepFold
{
    sessionId: string;
    step: StepInfo | null;
    outcome: StepStatus | null;
    hasAssistantText: boolean;
}

export function initialStep(sessionId: string): StepFold
{
    return { sessionId, step: null, outcome: null, hasAssistantText: false };
}

export function stepId(turn: number, step: number): string
{
    return `${turn}:${step}`;
}

function preview(text: string): string
{
    const characters = Array.from(text.replace(/\s+/gu, " ").trim());

    return characters.length > 120 ? characters.slice(0, 119).join("") + "…" : characters.join("");
}

function attemptStatus(stream: readonly AssistantStreamRecord[]): StepStatus | null
{
    const last = stream.findLast(record =>
        record.type === "chunk" && record.chunk.type === "finish");

    if (last?.type !== "chunk" || last.chunk.type !== "finish")
        return null;

    switch (last.chunk.reason.kind)
    {
        case "aborted": return "cancelled";

        case "error":
        case "max-tokens": return "failed";

        default: return "completed";
    }
}

function close(state: StepFold, status: StepStatus, time?: number): StepFold
{
    if (!state.step || state.step.status !== "running")
        return state;

    return {
        ...state,
        step: {
            ...state.step,
            status,
            ...(time === undefined ? {} : { finishedAt: time })
        }
    };
}

// A compact read-side projection: no messages, tool payloads or previous Steps are retained.
export function advanceStep(state: StepFold, event: SessionEvent): StepFold
{
    if (event.type === "step/start")
    {
        return {
            ...initialStep(state.sessionId),
            step: {
                sessionId: state.sessionId,
                turnId: String(event.data.turn),
                stepId: stepId(event.data.turn, event.data.step),
                description: "Model response",
                status: "running",
                toolCount: 0,
                tools: [],
                startedAt: event.time
            }
        };
    }

    const step = state.step;

    if (!step || step.status !== "running")
        return state;

    switch (event.type)
    {
        case "assistant/message":
        {
            if (
                step.stepId !== stepId(event.data.turn, event.data.step) ||
                event.surfaceOp !== "append"
            )
                return state;

            const message = readMessage(event);
            const outcome = event.data.interrupted
                ? "cancelled"
                : attemptStatus(event.data.stream) ?? "completed";

            if (!message || state.hasAssistantText)
                return { ...state, outcome };

            const description = preview(message.content);

            return { ...state, outcome, hasAssistantText: true, step: { ...step, description } };
        }

        case "assistant/attempt":
            if (step.stepId !== stepId(event.data.turn, event.data.step))
                return state;

            // An attempt without an accepted message was interrupted; a successful retry supersedes it.
            return {
                ...state,
                outcome: attemptStatus(event.data.stream) === "failed" ? "failed" : "cancelled"
            };

        case "tool/call":
        {
            if (step.stepId !== stepId(event.data.turn, event.data.step))
                return state;

            if (step.tools.some(tool => tool.callId === event.data.callId))
                return state;

            const tool: ToolInfo = {
                callId: event.data.callId,
                name: event.data.name,
                status: "running"
            };
            const tools = [...step.tools, tool];
            const description = state.hasAssistantText || step.description.endsWith("…")
                ? step.description
                : preview(
                    step.toolCount ? `${step.description}, ${event.data.name}` : event.data.name
                );

            return { ...state, step: { ...step, description, tools, toolCount: tools.length } };
        }

        case "tool/result":
        {
            if (
                step.stepId !== stepId(event.data.turn, event.data.step) ||
                event.surfaceOp !== "append"
            )
                return state;

            // Native recovery records do not establish that the tool actually failed.
            if (isRecoveryResult(event))
            {
                return state.outcome === "failed" || state.outcome === "cancelled"
                    ? state
                    : { ...state, outcome: "cancelled" };
            }

            const status = toolResultStatus(event);
            const tool = step.tools.find(tool => tool.callId === event.data.message.toolCallId);

            if (!tool || tool.status !== "running" || status === "running")
                return state;

            const tools = step.tools.map(item => item === tool ? { ...item, status } : item);

            return { ...state, step: { ...step, tools } };
        }

        case "step/end":
            if (step.stepId !== stepId(event.data.turn, event.data.step))
                return state;

            return close(state, state.outcome ?? "cancelled", event.time);

        case "turn/end":
        {
            if (step.turnId !== String(event.data.turn))
                return state;

            const reason = event.data.reason.kind;

            if (reason === "aborted" || reason === "interrupted" || reason === "forked")
                return close(state, "cancelled", event.time);

            if (reason === "error" || reason === "blocked")
                return close(state, "failed", event.time);

            return close(state, state.outcome ?? "cancelled", event.time);
        }

        case "session/end-seed":
            return close(state, "cancelled");

        default:
            return state;
    }
}

export function isRecoveryResult(event: SessionEvent<"tool/result">): boolean
{
    const code = event.data.error?.code;

    return code === "TOOL_OUTCOME_UNKNOWN" || code === "TOOL_NOT_STARTED";
}

export function toolResultStatus(event: SessionEvent<"tool/result">): ToolStatus
{
    return isRecoveryResult(event)
        ? "running"
        : event.data.message.isError ? "failed" : "completed";
}

export function historicalStep(step: StepInfo, running: boolean): StepInfo
{
    return !running && step.status === "running" ? { ...step, status: "cancelled" } : step;
}
