import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { createInterface } from "node:readline";
import { parseMi, miField, quoteMi, threadState, prepareCommand } from "./mi.ts";

type State = "disconnected" | "connecting" | "halted" | "running" | "unknown";
type Result = { name: string; data: string; output: string };
type Pending = {
    token: string;
    output: string;
    resolve(result: Result): void;
    reject(error: Error): void;
    timer: NodeJS.Timeout;
};

const outputLimit = 65536;
const defaultWait = 5000;

function append(previous: string, next: string): string
{
    if (previous.length >= outputLimit) return previous;
    const remaining = outputLimit - previous.length;
    return next.length <= remaining
        ? previous + next
        : previous + next.slice(0, remaining) + "\n[output truncated]";
}

// Cancel the caller's wait, not the command already sent to GDB.
function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T>
{
    return new Promise((resolve, reject) =>
    {
        const abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
        operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
        if (signal.aborted) abort();
    });
}

export class GdbSession
{
    private readonly child: ChildProcessWithoutNullStreams;
    private readonly events = new EventEmitter();
    private readonly closed: Promise<void>;
    private readonly commandTimeoutMs: number;
    private pending?: Pending;
    private token = 0;
    private stopSequence = 0;
    private eventSequence = 0;
    private stopReason?: string;
    private stopRecord?: string;
    private state: State = "connecting";
    private busy = false;
    private closing = false;
    private ended = false;
    private closeOperation?: Promise<void>;
    private failure?: string;
    private diagnostics = "";

    constructor(executable: string, cwd: string, commandTimeoutMs = 60000)
    {
        this.commandTimeoutMs = commandTimeoutMs;
        this.child = spawn(executable, ["--quiet", "--nx", "--interpreter=mi2"], {
            cwd, windowsHide: true, shell: false
        });

        this.closed = new Promise(resolve =>
        {
            this.child.once("close", (code, signal) =>
            {
                this.ended = true;
                this.state = "disconnected";
                this.stopReason = undefined;
                this.stopRecord = undefined;
                if (!this.closing && !this.failure)
                    this.failure = `GDB exited (${code ?? signal ?? "unknown"})`;
                this.rejectPending(new Error(this.failure ?? "GDB closed"));
                this.events.emit("change");
                resolve();
            });
        });

        this.child.on("error", error => this.fail(error));
        this.child.stdin.on("error", error =>
        {
            if (!this.closing) this.fail(error);
        });
        this.child.stderr.setEncoding("utf8");
        this.child.stderr.on("data", (text: string) =>
        {
            this.diagnostics = append(this.diagnostics, text);
            if (this.pending) this.pending.output = append(this.pending.output, text);
        });
        const lines = createInterface({ input: this.child.stdout, crlfDelay: Infinity });
        lines.on("line", line =>
        {
            try { this.receive(line); }
            catch (error) { this.fail(new Error(`Invalid MI record: ${String(error)}`)); }
        });
    }

    get finished(): Promise<void> { return this.closed; }
    get isClosed(): boolean { return this.ended; }

    status()
    {
        return {
            state: this.state,
            busy: this.busy || this.closing,
            ...(this.stopReason ? { stopReason: this.stopReason } : {}),
            ...(this.stopRecord ? { stopRecord: this.stopRecord } : {}),
            ...(this.failure ? { error: this.failure, diagnostics: this.diagnostics } : {})
        };
    }

    private rejectPending(error: Error): void
    {
        const pending = this.pending;
        if (!pending) return;
        this.pending = undefined;
        clearTimeout(pending.timer);
        pending.reject(error);
    }

    private fail(error: Error): void
    {
        const firstFailure = this.failure === undefined;
        this.failure ??= error.message;
        if (!this.ended)
        {
            this.state = "unknown";
            this.stopReason = undefined;
            this.stopRecord = undefined;
        }
        this.rejectPending(error);
        this.events.emit("change");
        // Never allow another command after a protocol/transport failure.
        this.closing = true;
        if (!this.ended && firstFailure) this.child.kill("SIGKILL");
    }

    private receive(line: string): void
    {
        const record = parseMi(line);
        if (!record)
        {
            if (this.pending && line.trim() && line.trim() !== "(gdb)")
                this.pending.output = append(this.pending.output, line + "\n");
            return;
        }
        if (record.kind === "stream")
        {
            if (this.pending) this.pending.output = append(this.pending.output, record.text);
            return;
        }
        if (record.kind === "async")
        {
            if (record.prefix === "*" && record.name === "running")
            {
                this.eventSequence++;
                this.state = "running";
                this.stopReason = undefined;
                this.stopRecord = undefined;
            }
            else if (record.prefix === "*" && record.name === "stopped")
            {
                this.eventSequence++;
                this.stopSequence++;
                this.stopReason = miField(record.data, "reason");
                this.stopRecord = line.slice(0, outputLimit);
                this.state = this.stopReason?.startsWith("exited") ? "unknown" : "halted";
            }
            else if (record.prefix === "=" && record.name === "thread-group-exited")
            {
                this.eventSequence++;
                this.state = "unknown";
                this.stopReason = undefined;
                this.stopRecord = undefined;
            }
            this.events.emit("change");
            return;
        }

        const pending = this.pending;
        if (!pending || pending.token !== record.token) return;
        this.pending = undefined;
        clearTimeout(pending.timer);
        pending.resolve({ name: record.name, data: record.data, output: pending.output });
    }

    private send(mi: string, closing = false): Promise<Result>
    {
        if (this.ended || this.failure || (this.closing && !closing) || this.pending)
            return Promise.reject(new Error("GDB is not ready for a command"));

        return new Promise((resolve, reject) =>
        {
            const token = String(++this.token);
            const timer = setTimeout(() =>
                this.fail(new Error(`GDB response timeout: ${mi.split(" ")[0]}`)),
            this.commandTimeoutMs);

            this.pending = { token, output: "", resolve, reject, timer };
            this.child.stdin.write(`${token}${mi}\n`, error =>
            {
                if (error && this.pending?.token === token) this.fail(error);
            });
        });
    }

    private async checked(mi: string, expected = "done"): Promise<Result>
    {
        const result = await this.send(mi);
        if (result.name !== expected)
            throw new Error(miField(result.data, "msg") ?? `GDB returned ${result.name}: ${mi}`);
        return result;
    }

    async open(elf: string, target: string, signal: AbortSignal): Promise<void>
    {
        this.busy = true;
        const initialize = async () =>
        {
            for (const command of [
                "-gdb-set pagination off", "-gdb-set confirm off", "-gdb-set mi-async 1",
                "-gdb-set non-stop off", "-gdb-set auto-load off",
                `-file-exec-and-symbols ${quoteMi(elf)}`
            ])
            {
                signal.throwIfAborted();
                await this.checked(command);
            }
            signal.throwIfAborted();
            await this.checked(`-target-select remote ${target}`, "connected");
            signal.throwIfAborted();
            await this.refreshState();
        };
        const operation = initialize().finally(() => { this.busy = false; });
        await abortable(operation, signal);
    }

    private async refreshState(): Promise<void>
    {
        const version = this.eventSequence;
        const result = await this.send("-thread-info");
        if (version === this.eventSequence)
        {
            this.state = result.name === "done" ? threadState(result.data) : "unknown";
            if (this.state !== "halted")
            {
                this.stopReason = undefined;
                this.stopRecord = undefined;
            }
        }
        if (this.state === "connecting") this.state = "unknown";
    }

    private waitStopped(sequence: number, timeoutMs: number, signal: AbortSignal): Promise<boolean>
    {
        return new Promise((resolve, reject) =>
        {
            const finish = (error?: unknown, timedOut = false) =>
            {
                clearTimeout(timer);
                this.events.off("change", check);
                signal.removeEventListener("abort", abort);
                if (error !== undefined) reject(error);
                else resolve(timedOut);
            };
            const check = () =>
            {
                if (this.ended || this.closing || this.failure)
                    finish(new Error(this.failure ?? "GDB session closed"));
                else if (this.stopSequence > sequence && this.state !== "running") finish();
            };
            const abort = () => finish(signal.reason ?? new Error("Cancelled"));
            const timer = setTimeout(() => finish(undefined, true), timeoutMs);
            this.events.on("change", check);
            signal.addEventListener("abort", abort, { once: true });
            if (signal.aborted) abort();
            else check();
        });
    }

    async command(command: string, wait: boolean | undefined, timeoutMs: number | undefined,
        signal: AbortSignal)
    {
        signal.throwIfAborted();
        if (this.busy || this.closing || this.ended) throw new Error("GDB session is busy or closed");
        const prepared = prepareCommand(command);
        const timeout = timeoutMs ?? defaultWait;
        if (!Number.isInteger(timeout) || timeout < 1 || timeout > 300000)
            throw new Error("timeoutMs must be between 1 and 300000");

        this.busy = true;
        const sequence = this.stopSequence;
        const version = this.eventSequence;
        const run = async () =>
        {
            const result = await this.send(prepared.mi);
            if (result.name === "error")
                return { ok: false, output: result.output, error: miField(result.data, "msg") ?? "GDB error" };
            if (!["done", "running", "connected"].includes(result.name))
            {
                this.fail(new Error(`Unexpected GDB result: ${result.name}`));
                throw new Error("Unexpected GDB result; session is closing");
            }

            // ^running alone does not establish that the target is still running.
            const startsExecution = /^-exec-(?:continue|step|next|finish|run|until|jump)(?:-instruction)?(?: |$)/
                .test(prepared.mi);
            if ((result.name === "running" || startsExecution) && version === this.eventSequence)
            {
                this.state = "unknown";
                this.stopReason = undefined;
                this.stopRecord = undefined;
            }

            const timedOut = (wait ?? prepared.wait) && !signal.aborted
                ? await this.waitStopped(sequence, timeout, signal)
                : false;
            if (/^monitor(?: |$)/.test(command.trim()) && !signal.aborted)
                await this.refreshState();

            return {
                ok: true,
                output: result.output,
                ...(prepared.raw ? { mi: append("", `^${result.name}${result.data ? "," + result.data : ""}`) } : {}),
                ...(timedOut ? { timedOut: true } : {})
            };
        };
        const operation = run().finally(() => { this.busy = false; });
        const result = await abortable(operation, signal);
        return { ...this.status(), ...result };
    }

    close(): Promise<void>
    {
        if (this.closeOperation) return this.closeOperation;
        this.closing = true;
        this.events.emit("change");
        this.closeOperation = this.shutdown().finally(() => { this.closeOperation = undefined; });
        return this.closeOperation;
    }

    private async shutdown(): Promise<void>
    {
        if (this.ended) return;
        // No explicit target halt, resume, reset or detach on close.
        if (!this.pending && !this.failure)
        {
            const exit = this.send("-gdb-exit", true);
            let timer: NodeJS.Timeout | undefined;
            try
            {
                await Promise.race([exit, new Promise<void>(resolve =>
                {
                    timer = setTimeout(resolve, 2000);
                })]);
            }
            catch { /* The process may exit before the result arrives. */ }
            finally { clearTimeout(timer); }
        }
        if (!this.ended)
        {
            // Give a graceful exit a moment to finish, then terminate the host process.
            const kill = setTimeout(() => this.child.kill("SIGKILL"), 500);
            let deadline: NodeJS.Timeout | undefined;
            try
            {
                await Promise.race([this.closed, new Promise<never>((_, reject) =>
                {
                    deadline = setTimeout(() => reject(new Error("GDB process did not exit")), 5000);
                })]);
            }
            finally
            {
                clearTimeout(kill);
                clearTimeout(deadline);
                if (!this.ended) this.rejectPending(new Error("GDB cleanup incomplete"));
            }
        }
    }
}
