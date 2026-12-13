import { test } from "node:test";
import assert from "node:assert/strict";
import { runTurn, TurnCapture } from "../plugins/agent-execution/run-turn.ts";

function fixture()
{
    const active = new Map();
    let idle;
    let turn = 0;
    const agent = {
        status: "idle",
        inbox: { nextTurn: [], nextStep: [] },
        followup(message)
        {
            this.status = "running";
            idle = Promise.withResolvers();
            turn++;
            active.get(this).start(turn);
            active.get(this).claim(message.id, turn);
        },
        whenIdle()
        {
            return idle?.promise ?? Promise.resolve();
        },
        cancel()
        {
            active.get(this).end(turn, "aborted");
            this.status = "idle";
            idle.resolve();
        }
    };

    function start(id, signal = new AbortController().signal)
    {
        const capture = new TurnCapture(id);
        const promise = runTurn(agent, { id }, capture, active, signal);
        return { capture, promise };
    }

    function complete(reason = "completed")
    {
        active.get(agent).end(turn, reason);
        agent.status = "idle";
        idle.resolve();
    }

    function output(capture, value)
    {
        const execution = {};
        capture.stage(execution, value);
        capture.confirm(execution, false);
        return execution;
    }

    return { agent, active, start, complete, output };
}

test("return only after authoritative output, turn/end and idle; reuse same agent", async () =>
{
    const f = fixture();
    const first = f.start("one");
    let settled = false;
    void first.promise.then(() => { settled = true; });
    f.output(first.capture, { answer: 42 });
    await Promise.resolve();
    assert.equal(settled, false);
    f.complete();
    assert.deepEqual(await first.promise, { answer: 42 });
    assert.equal(f.active.size, 0);

    const second = f.start("two");
    f.output(second.capture, { answer: 50 });
    f.complete();
    assert.deepEqual(await second.promise, { answer: 50 });
});

test("no accepted result is a failure", async () =>
{
    const f = fixture();
    const run = f.start("one");
    f.complete();
    await assert.rejects(run.promise, /without structured output/);
});

test("failed tool result can retry; other execution cannot commit it", async () =>
{
    const f = fixture();
    const run = f.start("one");
    const execution = {};
    run.capture.stage(execution, { answer: 0 });
    run.capture.confirm({}, false);
    assert.equal(run.capture.isCaptured(), false);
    run.capture.confirm(execution, true);
    f.output(run.capture, { answer: 42 });
    f.complete();
    assert.deepEqual(await run.promise, { answer: 42 });
});

test("non-completed Turn invalidates even a captured result", async () =>
{
    const f = fixture();
    const run = f.start("one");
    f.output(run.capture, { answer: 42 });
    f.complete("error");
    await assert.rejects(run.promise, /Turn did not complete: error/);
});

test("abort cancels and waits for idle; reservation is released", async () =>
{
    const f = fixture();
    const controller = new AbortController();
    const run = f.start("one", controller.signal);
    controller.abort();
    await assert.rejects(run.promise, { name: "AbortError" });
    assert.equal(f.agent.status, "idle");
    assert.equal(f.active.size, 0);
});

test("parallel calls are rejected before sending a second message", async () =>
{
    const f = fixture();
    const run = f.start("one");
    await assert.rejects(f.start("two").promise, /idle with an empty inbox/);
    f.output(run.capture, { answer: 42 });
    f.complete();
    await run.promise;
});

test("unclaimed or stale execution cannot supply a result", () =>
{
    const capture = new TurnCapture("one");
    capture.start(1);
    capture.claim("other", 1);
    assert.throws(() => capture.stage({}, 42), /not available/);
    capture.end(1, "completed");
    assert.throws(() => capture.result(), /Unexpected Turn ending/);
});

test("additional Turn prevents successful result attribution", async () =>
{
    const f = fixture();
    const run = f.start("one");
    f.output(run.capture, 42);
    run.capture.start(2);
    f.complete();
    await assert.rejects(run.promise, /Unexpected additional Turn/);
});

test("already aborted call sends nothing", async () =>
{
    const f = fixture();
    const signal = AbortSignal.abort();
    await assert.rejects(f.start("one", signal).promise, { name: "AbortError" });
    assert.equal(f.active.size, 0);
    assert.equal(f.agent.status, "idle");
});

test("post-result duplicate output is rejected", () =>
{
    const capture = new TurnCapture("one");
    capture.start(1);
    capture.claim("one", 1);
    const exec = {};
    capture.stage(exec, 42);
    capture.confirm(exec, false);
    assert.throws(() => capture.stage({}, 50), /not available/);
});
