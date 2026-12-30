import { execFile, spawn } from "node:child_process";
import { join } from "node:path";
import { WorkflowError, failure } from "./errors.ts";
import { root } from "./files.ts";

export interface Identity
{
    name: string;
    tag: string;
}

export interface Run extends Identity
{
    status: "starting" | "running" | "stopping";
}

export interface Finished extends Identity
{
    status: "completed" | "failed" | "stopped";
    error?: string;
}

interface Events
{
    started(info: Identity): void;
    finished(info: Finished): void;
}

const script = join(root, "src/runner.ts");

function environment(run: boolean): NodeJS.ProcessEnv
{
    const env: NodeJS.ProcessEnv = {};
    const keys = ["PATH", "SystemRoot", "TEMP", "TMP", "TMPDIR", "LANG"];

    if (run)
        keys.push("CORE_TOKEN", "CORE_RPC_PORT");

    for (const key of keys)
    {
        if (process.env[key] !== undefined)
            env[key] = process.env[key];
    }

    return env;
}

function lastLine(text: string)
{
    const value = text.trimEnd();

    return value.slice(value.lastIndexOf("\n") + 1);
}

function inspectionError(stderr: string, cause: Error)
{
    try
    {
        const { stage, message, diagnostics } = JSON.parse(lastLine(stderr));

        if (
            ["file", "typecheck", "import", "settings"].includes(stage) &&
            typeof message === "string" &&
            Array.isArray(diagnostics)
        )
            return new WorkflowError(stage, message, diagnostics);
    }
    catch
    {
        // The process may have failed before reaching Runner's error handler.
    }

    return failure("spawn", cause);
}

function inspect(name: string, path: string, signal: AbortSignal): Promise<object>
{
    signal.throwIfAborted();

    return new Promise((resolve, reject) =>
    {
        const options = {
            cwd: root,
            env: environment(false),
            windowsHide: true,
            encoding: "utf8" as const,
            killSignal: "SIGKILL" as const,
            timeout: 30000,
            signal
        };

        execFile(process.execPath, [script, path, "--no-run"], options,
            (error, stdout, stderr) =>
            {
                if (error)
                {
                    if (signal.aborted)
                        reject(signal.reason);
                    else if (error.killed && error.signal === "SIGKILL")
                        reject(new WorkflowError("timeout", "Inspection exceeded 30 seconds"));
                    else
                        reject(inspectionError(stderr, error));

                    return;
                }

                try
                {
                    const details = JSON.parse(lastLine(stdout));

                    if (details.name !== name)
                        throw new WorkflowError("file", "Workflow name must match its filename");

                    if (!details.schema || details.schema.type !== "object")
                        throw new Error("Missing workflow settings schema");

                    resolve(details.schema);
                }
                catch (cause)
                {
                    reject(failure("settings", cause));
                }
            });
    });
}

export function processes(events: Events)
{
    const active = new Map<string, { info: Run; stop(): Promise<void> }>();

    async function start(
        identity: Identity,
        path: string,
        input: unknown,
        signal: AbortSignal
    )
    {
        signal.throwIfAborted();

        const { tag } = identity;
        const settings = JSON.stringify(input === undefined ? {} : input);
        const args = [script, path, "--tag", tag, "--settings", settings];
        const child = spawn(process.execPath, args, {
            cwd: root,
            env: environment(true),
            stdio: ["ignore", "inherit", "pipe"],
            windowsHide: true
        });

        const info: Run = { ...identity, status: "starting" };
        const created = Promise.withResolvers<void>();
        const exited = Promise.withResolvers<void>();
        let timer: NodeJS.Timeout | undefined;
        let started = false;
        let stderr = "";

        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) =>
        {
            process.stderr.write(chunk);
            stderr = (stderr + chunk).slice(-4096);
        });

        function stop()
        {
            if (info.status !== "stopping")
            {
                info.status = "stopping";
                child.kill("SIGTERM");
                timer = setTimeout(() => child.kill("SIGKILL"), 5000);
            }

            return exited.promise;
        }

        active.set(tag, { info, stop });

        child.once("spawn", () =>
        {
            started = true;

            if (info.status === "starting")
                info.status = "running";

            created.resolve();
            events.started(identity);
        });

        child.on("error", cause =>
        {
            if (!started)
            {
                active.delete(tag);
                created.reject(failure("spawn", cause));
            }
            else
                stderr = cause.message;
        });

        child.once("close", (code, reason) =>
        {
            clearTimeout(timer);
            active.delete(tag);
            exited.resolve();

            if (!started)
                return;

            if (info.status === "stopping")
                events.finished({ ...identity, status: "stopped" });
            else if (code === 0)
                events.finished({ ...identity, status: "completed" });
            else
            {
                const error = stderr.trim() || `Runner exited (${reason ?? code})`;
                events.finished({ ...identity, status: "failed", error });
            }
        });

        await created.promise;

        return { tag };
    }

    function runs(name?: string)
    {
        return [...active.values()]
            .filter(({ info }) => name === undefined || info.name === name)
            .map(({ info }) => ({ ...info }));
    }

    async function stop(tag: string)
    {
        const run = active.get(tag);

        if (!run)
            throw new WorkflowError("stop", "Unknown active workflow tag");

        await run.stop();

        return { stopped: true };
    }

    async function close()
    {
        await Promise.all([...active.values()].map(run => run.stop()));
    }

    return { start, inspect, runs, stop, close };
}
