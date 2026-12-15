import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseMi, quoteMi, decodeMi, miField, threadState, prepareCommand } from "../plugins/gdb/mi.ts";
import { GdbSession } from "../plugins/gdb/session.ts";
import { apply } from "../plugins/gdb/index.ts";

// The protocol fixture is a real child process, not real GDB or a target board.
// A shebang executable is used, so process tests run on POSIX only.
const posix = { skip: process.platform === "win32" ? "Requires POSIX fixture executable" : false };
const signal = () => new AbortController().signal;

const fixture = String.raw`#!/usr/bin/env node
const { createInterface } = require('node:readline');
const { appendFileSync } = require('node:fs');
let running = false;
const send = text => process.stdout.write(text + '\n');
createInterface({ input: process.stdin }).on('line', line => {
    appendFileSync('commands.log', line + '\n');
    const [, token, command] = /^(\d+)(.*)$/.exec(line);
    const done = () => send(token + '^done');
    if (command.startsWith('-target-select')) {
        if (command.includes(':9999')) send(token + '^error,msg="Connection refused"');
        else send(token + '^connected');
    } else if (command === '-thread-info') {
        send(token + '^done,threads=[{id="1",state="' + (running ? 'running' : 'stopped') + '"}]');
    } else if (command === '-exec-continue') {
        running = true; send(token + '^running'); send('*running,thread-id="all"');
    } else if (command === '-exec-next') {
        running = false; send('*running,thread-id="all"');
        send('*stopped,reason="end-stepping-range",frame={func="main",line="42"}');
        send(token + '^running');
    } else if (command === '-exec-interrupt') {
        done(); setTimeout(() => { running = false; send('*stopped,reason="signal-received"'); }, 20);
    } else if (command.includes('print uptime_ms')) {
        process.stdout.write('~"$1 = ');
        setTimeout(() => { send('1250\\n"'); done(); }, 10);
    } else if (command.includes('print missing')) {
        send(token + '^error,msg="No symbol \\"missing\\""');
    } else if (command.includes('slow')) {
        setTimeout(done, 150);
    } else if (command.includes('silent')) {
        // Never reply; used to verify hard protocol timeout.
    } else if (command.includes('crash')) {
        process.exit(7);
    } else if (command.startsWith('-data-evaluate-expression')) {
        send(token + '^done,value="1250"');
    } else if (command === '-gdb-exit') {
        send(token + '^exit'); process.exit(0);
    } else done();
});
`;

async function setup(t, timeout = 1000)
{
    const cwd = await mkdtemp(join(tmpdir(), "harness-gdb-"));
    const executable = join(cwd, "fake-gdb");
    await writeFile(executable, fixture, { mode: 0o700 });
    const session = new GdbSession(executable, cwd, timeout);
    t.after(async () => { await session.close(); await rm(cwd, { recursive: true, force: true }); });
    return { session, cwd, executable };
}

test("MI quoting, UTF-8 octal, nested fields and raw records", () =>
{
    const text = 'C:\\work dir\\firmware.elf "quoted"\n';
    assert.equal(decodeMi(quoteMi(text)), text);
    assert.equal(decodeMi('"\\320\\237\\321\\200\\320\\270\\320\\262\\320\\265\\321\\202"'), "Привет");
    assert.deepEqual(parseMi('12^done,value="42"'), { kind: "result", token: "12", name: "done", data: 'value="42"' });
    assert.equal(miField('frame={func="a,b",reason="wrong"},reason="breakpoint-hit"', "reason"), "breakpoint-hit");
    assert.equal(threadState('threads=[{frame={func="state=running"},state="stopped"}]'), "halted");
    assert.equal(threadState('threads=[]'), "unknown");
    assert.equal(threadState('threads=[{state="stopped"},{state="running"}]'), "running");
    assert.equal(parseMi('~"a\\tb\\n"').text, 'a\tb\n');
});

test("command mapping and lifecycle protection", () =>
{
    assert.deepEqual(prepareCommand("continue"), { mi: "-exec-continue", wait: false, raw: false });
    assert.equal(prepareCommand("next").wait, true);
    assert.equal(prepareCommand("-exec-next").wait, true);
    assert.equal(prepareCommand("print uptime_ms").mi, '-interpreter-exec console "print uptime_ms"');
    assert.throws(() => prepareCommand("quit"));
    assert.throws(() => prepareCommand("-gdb-exit"));
    assert.throws(() => prepareCommand("set mi-async off"));
    assert.throws(() => prepareCommand("print 1\n2-gdb-exit"));
});

test("open, split CLI output, raw MI and graceful close", posix, async t =>
{
    const { session, cwd } = await setup(t);
    await session.open(join(cwd, "build space", "firmware.elf"), "localhost:3333", signal());
    assert.equal(session.status().state, "halted");
    const print = await session.command("print uptime_ms", undefined, undefined, signal());
    assert.equal(print.output, "$1 = 1250\n");
    assert.equal(print.ok, true);
    const raw = await session.command("-data-evaluate-expression uptime_ms", undefined, undefined, signal());
    assert.equal(raw.mi, '^done,value="1250"');
    await session.close();
    const log = await readFile(join(cwd, "commands.log"), "utf8");
    assert.match(log, /-file-exec-and-symbols ".*build space/);
    assert.match(log, /-gdb-exit/);
    assert.doesNotMatch(log, /-exec-interrupt|-exec-continue|monitor|target-detach/);
    assert.equal(session.status().state, "disconnected");
});

test("continue timeout leaves target running; explicit interrupt waits", posix, async t =>
{
    const { session } = await setup(t);
    await session.open("firmware.elf", "localhost:3333", signal());
    const result = await session.command("continue", true, 30, signal());
    assert.equal(result.timedOut, true);
    assert.equal(result.state, "running");
    assert.equal((await session.command("interrupt", undefined, 500, signal())).state, "halted");
});

test("stop before command result is not lost", posix, async t =>
{
    const { session } = await setup(t);
    await session.open("firmware.elf", "localhost:3333", signal());
    const result = await session.command("next", undefined, 200, signal());
    assert.equal(result.state, "halted");
    assert.equal(result.stopReason, "end-stepping-range");
    assert.equal(result.timedOut, undefined);
});

test("command error does not destroy session", posix, async t =>
{
    const { session } = await setup(t);
    await session.open("firmware.elf", "localhost:3333", signal());
    const failed = await session.command("print missing", undefined, undefined, signal());
    assert.equal(failed.ok, false);
    assert.match(failed.error, /No symbol/);
    assert.equal((await session.command("print uptime_ms", undefined, undefined, signal())).ok, true);
});

test("abort waiting for stop leaves GDB and MCU running", posix, async t =>
{
    const { session } = await setup(t);
    await session.open("firmware.elf", "localhost:3333", signal());
    const controller = new AbortController();
    const waiting = session.command("continue", true, 5000, controller.signal);
    await delay(50); controller.abort();
    await assert.rejects(waiting, /abort/i);
    await delay(0);
    assert.equal(session.status().state, "running");
    assert.equal((await session.command("interrupt", undefined, 500, signal())).state, "halted");
});

test("abort outstanding command preserves serialization until reply", posix, async t =>
{
    const { session } = await setup(t);
    await session.open("firmware.elf", "localhost:3333", signal());
    const controller = new AbortController();
    const waiting = session.command("slow", false, undefined, controller.signal);
    await delay(20); controller.abort();
    await assert.rejects(waiting, /abort/i);
    await assert.rejects(session.command("print 1", false, undefined, signal()), /busy/);
    await delay(200);
    assert.equal((await session.command("print 1", false, undefined, signal())).ok, true);
});

test("missing MI result terminates process", posix, async t =>
{
    const { session } = await setup(t, 300);
    await session.open("firmware.elf", "localhost:3333", signal());
    await assert.rejects(session.command("silent", false, undefined, signal()), /response timeout/);
    await session.finished;
    assert.equal(session.status().state, "disconnected");
});

test("unexpected GDB exit fails pending command", posix, async t =>
{
    const { session } = await setup(t);
    await session.open("firmware.elf", "localhost:3333", signal());
    await assert.rejects(session.command("crash", false, undefined, signal()), /exited/);
    assert.equal(session.status().state, "disconnected");
});

test("failed executable rejects initialization and closes", posix, async t =>
{
    const cwd = await mkdtemp(join(tmpdir(), "harness-gdb-missing-"));
    const session = new GdbSession(join(cwd, "missing"), cwd, 1000);
    t.after(async () => { await session.close(); await rm(cwd, { recursive: true, force: true }); });
    await assert.rejects(session.open("firmware.elf", "localhost:3333", signal()));
    await session.finished;
    assert.equal(session.isClosed, true);
});

test("mock Harness: ownership, failed open, agent disposal, Core cleanup", posix, async t =>
{
    const cwd = await mkdtemp(join(tmpdir(), "harness-gdb-plugin-"));
    const executable = join(cwd, "fake-gdb");
    await writeFile(executable, fixture, { mode: 0o700 });
    const old = process.env.CORE_GDB_EXECUTABLE;
    process.env.CORE_GDB_EXECUTABLE = executable;
    const agents = new Map();
    const tools = new Map();
    const events = new Map();
    let cleanup;
    apply({
        agents, tools: { register: tool => tools.set(tool.name, tool) },
        on: (name, callback) => events.set(name, callback),
        effect: callback => { cleanup = callback(); }
    });
    t.after(async () => {
        await cleanup();
        if (old === undefined) delete process.env.CORE_GDB_EXECUTABLE;
        else process.env.CORE_GDB_EXECUTABLE = old;
        await rm(cwd, { recursive: true, force: true });
    });
    const a = { id: "a", session: { header: { cwd } } };
    const b = { id: "b", session: { header: { cwd } } };
    agents.set(a.id, a); agents.set(b.id, b);
    const call = async (agent, name, args) => JSON.parse(await tools.get(name).execute(args, { agent, signal: signal() }));
    const open = { action: "open", elf: "build/fw.elf", target: "localhost:3333" };
    assert.deepEqual([...tools.keys()], ["gdb_session", "gdb_command"]);
    await assert.rejects(call(a, "gdb_session", { ...open, target: "localhost:9999" }), /refused/);
    const first = call(a, "gdb_session", open);
    await assert.rejects(call(b, "gdb_session", open), /another agent/);
    await first;
    await assert.rejects(call(b, "gdb_command", { command: "continue" }), /another agent/);
    await assert.rejects(call(b, "gdb_session", { action: "close" }), /another agent/);
    assert.equal((await call(a, "gdb_command", { command: "print uptime_ms" })).output, "$1 = 1250\n");
    await events.get("agent/disposed")({ agent: a });
    assert.equal((await call(b, "gdb_session", { action: "status" })).state, "disconnected");
    await call(b, "gdb_session", open);
    await cleanup();
    await assert.rejects(call(b, "gdb_session", open), /live agent/);
});

test("continue defaults to non-blocking; later status observes target", posix, async t =>
{
    const { session } = await setup(t);
    await session.open("firmware.elf", "localhost:3333", signal());
    const result = await session.command("continue", undefined, 5000, signal());
    assert.equal(result.ok, true);
    assert.equal(result.timedOut, undefined);
    await delay(30);
    assert.equal(session.status().state, "running");
});

test("close interrupts stop wait without sending target control commands", posix, async t =>
{
    const { session, cwd } = await setup(t);
    await session.open("firmware.elf", "localhost:3333", signal());
    const waiting = session.command("continue", true, 5000, signal());
    const rejection = assert.rejects(waiting, /closed|closing/);
    await delay(30);
    await session.close();
    await rejection;
    assert.equal(session.isClosed, true);
    const log = await readFile(join(cwd, "commands.log"), "utf8");
    assert.match(log, /-gdb-exit/);
    assert.doesNotMatch(log, /-exec-interrupt|target-detach|monitor/);
});

test("close during outstanding MI command releases slot only after child exit", posix, async t =>
{
    const { session } = await setup(t);
    await session.open("firmware.elf", "localhost:3333", signal());
    const waiting = session.command("silent", false, undefined, signal());
    const rejection = assert.rejects(waiting, /closed|exited/);
    await delay(20);
    const closing = session.close();
    assert.equal(session.isClosed, false);
    await closing;
    await rejection;
    assert.equal(session.isClosed, true);
});
