import type { Context } from "@deepseek-ai/cordis";
import type { Agent } from "@deepseek-ai/dsh-agent";
import type { ToolRunContext } from "@deepseek-ai/dsh-tools";
import { isAbsolute, resolve } from "node:path";
import { GdbSession } from "./session.ts";

export const name = "gdb";
export const inject = ["agents", "tools"];

interface Ownership
{
    agent: Agent;
    session: GdbSession;
}

function object(args: unknown): Record<string, unknown>
{
    if (!args || typeof args !== "object" || Array.isArray(args))
        throw new Error("Expected tool arguments object");
    return args as Record<string, unknown>;
}

function string(value: unknown, name: string): string
{
    if (typeof value !== "string" || !value.trim() || /[\x00-\x1f\x7f]/.test(value))
        throw new Error(`Expected non-empty ${name} without control characters`);
    return value;
}

function targetAddress(value: unknown): string
{
    const target = string(value, "target");
    const match = /^(?:[\w.-]+|\[[0-9a-fA-F:]+\]):(\d{1,5})$/.exec(target);
    if (!match || Number(match[1]) < 1 || Number(match[1]) > 65535)
        throw new Error("Expected GDB Server TCP address, e.g. localhost:3333");
    return target;
}

function message(error: unknown): string
{
    return error instanceof Error ? error.message : String(error);
}

export function apply(ctx: Context): void
{
    let owner: Ownership | undefined;
    let disposed = false;
    const executable = process.env.CORE_GDB_EXECUTABLE || "arm-none-eabi-gdb";

    function caller(exec: ToolRunContext): Agent
    {
        exec.signal.throwIfAborted();
        const agent = exec.agent;
        const live = agent && ctx.agents.get(agent.id);
        if (disposed || !live || exec.parent !== undefined || live !== agent)
            throw new Error("GDB requires a direct call from a live agent");
        return live;
    }

    function owned(agent: Agent): Ownership | undefined
    {
        if (owner && owner.agent !== agent)
            throw new Error("GDB session is owned by another agent");
        return owner;
    }

    async function close(current: Ownership): Promise<void>
    {
        await current.session.close();
        if (owner === current && current.session.isClosed) owner = undefined;
    }

    async function open(agent: Agent, args: Record<string, unknown>, signal: AbortSignal)
    {
        if (owner) throw new Error("GDB session already exists; close it first");
        const cwd = agent.session.header.cwd;
        if (!cwd) throw new Error("Agent has no working directory");
        const elf = string(args.elf, "elf");
        if (isAbsolute(elf)) throw new Error("ELF path must be relative to the agent cwd");
        const target = targetAddress(args.target);
        signal.throwIfAborted();

        // Reserve the only slot synchronously, before any asynchronous initialization.
        const current = { agent, session: new GdbSession(executable, cwd) };
        owner = current;
        void current.session.finished.then(() =>
        {
            if (owner === current) owner = undefined;
        });
        try
        {
            await current.session.open(resolve(cwd, elf), target, signal);
            signal.throwIfAborted();
            if (owner !== current || current.session.isClosed || disposed)
                throw new Error("GDB session closed during initialization");
            return { ok: true, ...current.session.status() };
        }
        catch (error)
        {
            try { await close(current); }
            catch (cleanup) { throw new Error(`${message(error)}; cleanup: ${message(cleanup)}`); }
            throw error;
        }
    }

    ctx.tools.register({
        name: "gdb_session",
        description: "Manage the single Core GDB session, owned by the calling agent. " +
            "Start the external GDB Server first. Open loads ELF symbols, not firmware. " +
            "Close exits GDB without an explicit target reset, halt or resume. " +
            "Connection and disconnection may affect target execution depending on the server.",
        parameters: {
            type: "object",
            properties: {
                action: { type: "string", enum: ["open", "status", "close"] },
                elf: { type: "string", description: "ELF path relative to agent cwd (open only)" },
                target: { type: "string", description: "GDB Server host:port (open only)" }
            },
            required: ["action"],
            additionalProperties: false
        },
        output: {
            schema: { type: "string" },
            render: (_args, value) => [{ type: "text", text: String(value) }]
        },
        async execute(args: unknown, exec: ToolRunContext)
        {
            const agent = caller(exec);
            const request = object(args);
            const current = owned(agent);
            if (request.action === "open")
                return JSON.stringify(await open(agent, request, exec.signal));
            if (request.action !== "status" && request.action !== "close")
                throw new Error("Unknown GDB session action");
            if (request.elf !== undefined || request.target !== undefined)
                throw new Error("elf and target are only accepted for open");
            if (request.action === "close")
            {
                if (current) await close(current);
                return JSON.stringify({ ok: true, state: "disconnected", busy: false });
            }
            return JSON.stringify({
                ok: true,
                ...(current?.session.status() ?? { state: "disconnected", busy: false })
            });
        }
    });

    ctx.tools.register({
        name: "gdb_command",
        description: "Execute one GDB CLI or native MI command in your open GDB session. " +
            "Use continue (does not wait by default), interrupt, step, next, finish, stepi, " +
            "nexti (wait for a stop by default). For other commands wait defaults to false. " +
            "Use wait=true to wait for a new stop event; timeoutMs defaults to 5000 and " +
            "does not stop the target on expiry. Use gdb_session for lifecycle and status. " +
            "Only one command may be in flight; output can include asynchronous diagnostics.",
        parameters: {
            type: "object",
            properties: {
                command: { type: "string" },
                wait: { type: "boolean" },
                timeoutMs: { type: "integer", minimum: 1, maximum: 300000 }
            },
            required: ["command"],
            additionalProperties: false
        },
        output: {
            schema: { type: "string" },
            render: (_args, value) => [{ type: "text", text: String(value) }]
        },
        async execute(args: unknown, exec: ToolRunContext)
        {
            const current = owned(caller(exec));
            if (!current) throw new Error("Open a GDB session first");
            const request = object(args);
            const command = string(request.command, "command");
            if (request.wait !== undefined && typeof request.wait !== "boolean")
                throw new Error("wait must be a boolean");
            if (request.timeoutMs !== undefined && typeof request.timeoutMs !== "number")
                throw new Error("timeoutMs must be a number");
            return JSON.stringify(await current.session.command(
                command, request.wait, request.timeoutMs, exec.signal
            ));
        }
    });

    ctx.on("agent/disposed", async ({ agent }) =>
    {
        const current = owner;
        if (current?.agent !== agent) return;
        try { await close(current); }
        catch (error)
        {
            // Retain ownership if the child has not actually exited.
            console.error("[GDB] Agent disposal cleanup failed:", error);
        }
    });

    ctx.effect(() => async () =>
    {
        disposed = true;
        if (owner) await close(owner);
    });
}
