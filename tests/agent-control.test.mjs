import assert from "node:assert/strict";
import { test } from "node:test";
import { createExecutionGate } from "../plugins/agent-control/execution-gate.ts";

function setup()
{
    const controller = new AbortController();
    const events = [];
    let cancellations = 0;
    const gate = createExecutionGate(status => events.push(status), () =>
    {
        cancellations++;
        controller.abort(new Error("cancelled"));
    });

    return { gate, controller, events, cancellations: () => cancellations };
}

test("normal gate does not hold a step", async () =>
{
    const { gate, controller, events } = setup();
    assert.equal(await gate.admit(controller.signal), true);
    assert.deepEqual(events, []);
});

test("pause before first step; continue releases it", async () =>
{
    const { gate, controller, events } = setup();
    gate.pause();
    assert.equal(gate.status(), "pause_requested");
    const pending = gate.admit(controller.signal);
    assert.equal(gate.status(), "paused");
    gate.resume();
    assert.equal(await pending, true);
    assert.deepEqual(events, ["pause_requested", "paused", "normal"]);
});

test("repeated step does not accumulate permits", async () =>
{
    const { gate, controller } = setup();
    gate.pause();
    const first = gate.admit(controller.signal);
    gate.step();
    gate.step();
    assert.equal(await first, true);
    assert.equal(gate.status(), "stepping");
    const second = gate.admit(controller.signal);
    assert.equal(gate.status(), "paused");
    gate.step();
    assert.equal(await second, true);
    const third = gate.admit(controller.signal);
    assert.equal(gate.status(), "paused");
    gate.resume();
    assert.equal(await third, true);
});

test("continue cancels a requested pause; a later pause wins", async () =>
{
    const { gate, controller } = setup();
    gate.pause();
    gate.resume();
    assert.equal(await gate.admit(controller.signal), true);
    gate.pause();
    const held = gate.admit(controller.signal);
    gate.resume();
    gate.pause();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(gate.status(), "paused");
    gate.resume();
    assert.equal(await held, true);
});

test("turn end resets requested pause and stepping even before idle", async () =>
{
    const { gate, controller } = setup();
    gate.pause();
    gate.turnEnded();
    assert.equal(gate.status(), "normal");
    gate.pause();
    const held = gate.admit(controller.signal);
    gate.step();
    await held;
    gate.turnEnded();
    assert.equal(gate.status(), "normal");
});

test("soft stop during a step waits for boundary; continue and step cannot override", async () =>
{
    const { gate, controller, cancellations } = setup();
    gate.stop(false, true);
    assert.equal(gate.status(), "stopping");
    assert.equal(cancellations(), 0);
    assert.throws(() => gate.resume(), /stopping/);
    assert.throws(() => gate.step(), /stopping/);
    assert.throws(() => gate.pause(), /stopping/);
    await assert.rejects(gate.admit(controller.signal), /cancelled/);
    assert.equal(cancellations(), 1);
    gate.turnEnded();
    assert.equal(gate.status(), "stopping");
    gate.activityEnded();
    assert.equal(gate.status(), "normal");
    assert.equal(cancellations(), 1);
});

test("soft stop at an unstarted step cancels immediately", () =>
{
    const { gate, cancellations } = setup();
    gate.stop(false, true, true);
    assert.equal(cancellations(), 1);
    assert.equal(gate.status(), "stopping");
});

test("soft stop releases a held hook by cancellation, not admission", async () =>
{
    const { gate, controller, cancellations } = setup();
    gate.pause();
    const held = gate.admit(controller.signal);
    gate.stop(false, true);
    await assert.rejects(held, /cancelled/);
    assert.equal(cancellations(), 1);
    assert.equal(gate.status(), "stopping");
    gate.activityEnded();
    assert.equal(gate.status(), "normal");
});

test("force stop takes priority over pending soft stop", () =>
{
    const { gate, cancellations } = setup();
    gate.stop(false, true);
    gate.stop(true, true);
    gate.stop(true, true);
    assert.equal(cancellations(), 1);
    assert.equal(gate.status(), "stopping");
    gate.activityEnded();
    assert.equal(gate.status(), "normal");
});

test("force stop after a step release cannot admit a new step", async () =>
{
    const { gate, controller, cancellations } = setup();
    gate.pause();
    const held = gate.admit(controller.signal);
    gate.step();
    gate.stop(true, true);
    await assert.rejects(held, /cancelled/);
    assert.equal(cancellations(), 1);
});

test("external native abort releases the hook", async () =>
{
    const { gate, controller } = setup();
    gate.pause();
    const held = gate.admit(controller.signal);
    controller.abort(new Error("external abort"));
    await assert.rejects(held, /external abort/);
    gate.activityEnded();
    assert.equal(gate.status(), "normal");
});

test("idle stop clears pause without starting work", () =>
{
    const { gate, cancellations } = setup();
    gate.pause();
    gate.stop(false, false);
    assert.equal(gate.status(), "normal");
    assert.equal(cancellations(), 1);
});

test("activity completion catches stop that did not reach a hook", () =>
{
    const { gate, cancellations } = setup();
    gate.stop(false, true);
    gate.turnEnded();
    gate.activityEnded();
    assert.equal(cancellations(), 1);
    assert.equal(gate.status(), "normal");
});

test("disposal releases a held hook without admitting it", async () =>
{
    const { gate, controller } = setup();
    gate.pause();
    const held = gate.admit(controller.signal);
    gate.dispose();
    assert.equal(await held, false);
});

test("two agents have independent gates", async () =>
{
    const a = setup();
    const b = setup();
    a.gate.pause();
    const held = a.gate.admit(a.controller.signal);
    assert.equal(await b.gate.admit(b.controller.signal), true);
    b.gate.stop(true, true);
    assert.equal(a.gate.status(), "paused");
    a.gate.resume();
    assert.equal(await held, true);
});

test("cancellation failure is visible and can be retried", () =>
{
    let calls = 0;
    const gate = createExecutionGate(() => {}, () =>
    {
        if (++calls === 1) throw new Error("native failure");
    });
    assert.throws(() => gate.stop(true, true), /native failure/);
    assert.equal(gate.status(), "stopping");
    gate.stop(true, true);
    assert.equal(calls, 2);
    gate.activityEnded();
    assert.equal(gate.status(), "normal");
});

test("step/end and turn/end fallbacks cancel once without admitting another step", () =>
{
    const { gate, cancellations } = setup();
    gate.stop(false, true);
    gate.stopAtBoundary();
    gate.turnEnded();
    gate.stopAtBoundary();
    assert.equal(cancellations(), 1);
    assert.equal(gate.status(), "stopping");
    gate.activityEnded();
    assert.equal(gate.status(), "normal");
});
