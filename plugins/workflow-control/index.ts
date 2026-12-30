import type { Context } from "@deepseek-ai/cordis";
import type {} from "../workflow-storage/index.ts";
import { checkTag } from "../workflow-storage/tags.ts";
import { WorkflowError, failure } from "./errors.ts";
import * as files from "./files.ts";
import { processes } from "./processes.ts";
import type { Finished, Identity } from "./processes.ts";

export const name = "workflow-control";
export const inject = ["workflowStorage"];

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        workflowControl: ReturnType<typeof createService>;
    }

    interface Events
    {
        "workflow-control/started"(info: Identity): void;
        "workflow-control/finished"(info: Finished): void;
    }
}

function createService(ctx: Context)
{
    const lifetime = new AbortController();
    const runner = processes({
        started: info => ctx.emit("workflow-control/started", info),
        finished: info => ctx.emit("workflow-control/finished", info)
    });

    ctx.effect(() => async () =>
    {
        lifetime.abort();
        await runner.close();
    });

    function requestSignal(signal?: AbortSignal)
    {
        return signal
            ? AbortSignal.any([lifetime.signal, signal])
            : lifetime.signal;
    }

    const editing = new Set<string>();

    async function save(
        name: string,
        source: string,
        create: boolean,
        signal?: AbortSignal
    )
    {
        if (editing.has(name) || runner.runs(name).some(run => run.status === "starting"))
            throw new WorkflowError("file", "Workflow is being edited or started");

        editing.add(name);

        try
        {
            const cancellation = requestSignal(signal);

            await files.save(name, source, create, path =>
                runner.inspect(name, path, cancellation));
        }
        finally
        {
            editing.delete(name);
        }
    }

    async function start(name: string, input?: unknown, signal?: AbortSignal)
    {
        const cancellation = requestSignal(signal);
        cancellation.throwIfAborted();

        if (editing.has(name))
            throw new WorkflowError("file", "Workflow is being edited");

        const path = files.existing(name);
        const tag = await ctx.workflowStorage.getTag(name).catch(error =>
        {
            throw failure("tag", error);
        });

        try
        {
            return await runner.start({ name, tag }, path, input, cancellation);
        }
        catch (error)
        {
            throw failure("spawn", error);
        }
    }

    return {
        list: files.list,
        help: files.help,

        read(name: string)
        {
            return { source: files.read(name) };
        },

        settings(name: string, signal?: AbortSignal)
        {
            return runner.inspect(name, files.existing(name), requestSignal(signal));
        },

        async create(name: string, source: string, signal?: AbortSignal)
        {
            await save(name, source, true, signal);

            return { created: true };
        },

        async write(name: string, source: string, signal?: AbortSignal)
        {
            await save(name, source, false, signal);

            return { updated: true };
        },

        delete(name: string)
        {
            if (editing.has(name))
                throw new WorkflowError("file", "Workflow is being edited");

            if (runner.runs(name).length)
                throw new WorkflowError("file", "Stop active runs before deleting");

            files.remove(name);

            return { deleted: true };
        },

        start,

        runs(name?: string)
        {
            if (name !== undefined)
                files.filename(name);

            return runner.runs(name);
        },

        stop(tag: string)
        {
            checkTag(tag);

            return runner.stop(tag);
        }
    };
}

export function apply(ctx: Context): void
{
    ctx.provide("workflowControl", createService(ctx));
}
