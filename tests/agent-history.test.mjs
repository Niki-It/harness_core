import assert from "node:assert/strict";
import { test } from "node:test";
import { advanceStep, initialStep } from "../plugins/agent-history/step-summary.ts";
import { readStepDetails, readStepInfos } from "../plugins/agent-history/steps.ts";

function event(type, data, time, surfaceOp = "append")
{
    return { type, data, time, surfaceOp };
}

const start = event("step/start", { turn: 1, step: 1 }, 1);
const end = event("step/end", { turn: 1, step: 1 }, 9);

function call(callId, name = "read_file", step = 1)
{
    return event("tool/call", { turn: 1, step, callId, name, arguments: "{}" }, 2);
}

function result(callId, isError = false, code, surfaceOp = "append")
{
    return event("tool/result", {
        turn: 1,
        step: 1,
        message: { toolCallId: callId, isError },
        ...(code ? { error: { code } } : {})
    }, 3, surfaceOp);
}

function snapshot(events, running = true)
{
    return { header: { id: "session-1" }, events, running };
}

function assertConsistent(events, running = true)
{
    const source = snapshot(events, running);
    const steps = readStepInfos(source);
    for (const step of steps)
    {
        const details = readStepDetails(source, step.stepId);
        assert.ok(details);
        assert.equal(step.toolCount, step.tools.length);
        assert.deepEqual(details.tools.map(({ callId, name, status }) => ({ callId, name, status })), step.tools);
        const { messages, tools, ...summary } = details;
        const { tools: compact, ...expected } = step;
        assert.deepEqual(summary, expected);
        assert.ok(tools.every(tool => typeof tool.arguments === "string"));
    }
    return steps;
}

test("new step starts with an empty compact tool list", () =>
{
    const state = advanceStep(initialStep("session-1"), start);
    assert.deepEqual(state.step.tools, []);
    assert.equal(state.step.toolCount, 0);
});

test("tool calls and out-of-order results update distinct call IDs", () =>
{
    const events = [start, call("a"), call("b"), result("b", true), result("a"), end];
    let state = initialStep("session-1");
    for (let i = 0; i < events.length; i++)
    {
        const old = state;
        state = advanceStep(state, events[i]);
        assert.notEqual(state.step, old.step);
        assert.deepEqual(state.step, assertConsistent(events.slice(0, i + 1))[0]);
    }
    assert.deepEqual(state.step.tools, [
        { callId: "a", name: "read_file", status: "completed" },
        { callId: "b", name: "read_file", status: "failed" }
    ]);
    assert.equal(state.step.toolCount, 2);
});

test("tool updates are immutable, and duplicate or unrelated events do not change the view", () =>
{
    const initial = advanceStep(initialStep("session-1"), start);
    const started = advanceStep(initial, call("a"));
    const completed = advanceStep(started, result("a"));
    assert.deepEqual(initial.step.tools, []);
    assert.equal(started.step.tools[0].status, "running");
    assert.equal(completed.step.tools[0].status, "completed");
    assert.equal(advanceStep(completed, call("a")), completed);
    assert.equal(advanceStep(completed, result("a", true)), completed);
    assert.equal(advanceStep(completed, result("missing")), completed);
    assert.equal(advanceStep(completed, call("b", "bash", 2)), completed);
    assert.equal(advanceStep(started, result("a", true, undefined, "replace")), started);
});

test("recovery is not a confirmed tool failure, and closing a step preserves unknown results", () =>
{
    const events = [start, call("a"), call("b"), result("a", true, "TOOL_OUTCOME_UNKNOWN"),
        result("not-started", true, "TOOL_NOT_STARTED"), end];
    const [step] = assertConsistent(events, false);
    assert.equal(step.status, "cancelled");
    assert.deepEqual(step.tools.map(tool => tool.status), ["running", "running"]);
    const details = readStepDetails(snapshot(events, false), step.stepId);
    assert.equal(details.tools[0].result.error.code, "TOOL_OUTCOME_UNKNOWN");
    assert.equal(details.tools[0].finishedAt, undefined);
    assert.equal(details.tools[1].result, undefined);
});

test("short and detailed historical views agree for multiple steps and incomplete logs", () =>
{
    const events = [start, call("a"), result("a"), end,
        event("step/start", { turn: 1, step: 2 }, 10), call("b", "bash", 2)];
    const steps = assertConsistent(events, false);
    assert.equal(steps.length, 2);
    assert.equal(steps[0].tools[0].status, "completed");
    assert.equal(steps[1].status, "cancelled");
    assert.equal(steps[1].tools[0].status, "running");
});

test("tool arguments and raw results remain in details only", () =>
{
    const events = [start, call("a"), result("a"), end];
    const [step] = assertConsistent(events);
    const details = readStepDetails(snapshot(events), step.stepId);
    assert.deepEqual(Object.keys(step.tools[0]).sort(), ["callId", "name", "status"]);
    assert.equal(details.tools[0].arguments, "{}");
    assert.deepEqual(details.tools[0].result, events[2].data);
    assert.equal(details.tools[0].finishedAt, events[2].time);
});
