import type { StepDetails, StepInfo, ToolExecution } from "./types.ts";
import { readMessage } from "./messages.ts";
import type { HistorySnapshot } from "./session.ts";
import {
    advanceStep,
    historicalStep,
    initialStep,
    stepId,
    toolResultStatus
} from "./step-summary.ts";

export function readStepInfos(snapshot: HistorySnapshot, signal?: AbortSignal): StepInfo[]
{
    let state = initialStep(snapshot.header.id);
    const steps = new Map<string, StepInfo>();

    for (const event of snapshot.events)
    {
        signal?.throwIfAborted();

        const next = advanceStep(state, event);

        if (next.step && next.step !== state.step)
            steps.set(next.step.stepId, next.step);

        state = next;
    }

    return [...steps.values()].map(step => historicalStep(step, snapshot.running));
}

export function readStepDetails(
    snapshot: HistorySnapshot,
    id: string,
    signal?: AbortSignal
): StepDetails | undefined
{
    let state = initialStep(snapshot.header.id);
    let summary: StepInfo | undefined;
    const messages: StepDetails["messages"] = [];
    const tools = new Map<string, ToolExecution>();

    for (const event of snapshot.events)
    {
        signal?.throwIfAborted();

        const previous = state.step;
        state = advanceStep(state, event);

        if (state.step?.stepId === id)
            summary = state.step;

        switch (event.type)
        {
            case "user/message":
            case "assistant/message":
            {
                const belongs = event.type === "user/message"
                    ? state.step?.stepId === id && state.step.status === "running"
                    : stepId(event.data.turn, event.data.step) === id;

                if (!belongs)
                    break;

                const message = readMessage(event);

                if (message)
                    messages.push(message);

                break;
            }

            case "tool/call":
                if (
                    stepId(event.data.turn, event.data.step) !== id ||
                    previous?.stepId !== id ||
                    previous.status !== "running"
                )
                    break;

                if (tools.has(event.data.callId))
                    break;

                tools.set(event.data.callId, {
                    callId: event.data.callId,
                    name: event.data.name,
                    arguments: event.data.arguments,
                    status: "running",
                    startedAt: event.time
                });
                break;

            case "tool/result":
            {
                if (
                    stepId(event.data.turn, event.data.step) !== id ||
                    event.surfaceOp !== "append" ||
                    previous?.stepId !== id ||
                    previous.status !== "running"
                )
                    break;

                const tool = tools.get(event.data.message.toolCallId);

                if (!tool || tool.status !== "running")
                    break;

                const status = toolResultStatus(event);
                tool.result = event.data;

                if (status === "running")
                    break;

                tool.status = status;
                tool.finishedAt = event.time;
                break;
            }
        }
    }

    if (!summary)
        return;

    // The fold owns names, ordering and statuses; this pass only adds tool details.
    return {
        ...historicalStep(summary, snapshot.running),
        messages,
        tools: summary.tools.map(tool => ({ ...tools.get(tool.callId)!, ...tool }))
    };
}
