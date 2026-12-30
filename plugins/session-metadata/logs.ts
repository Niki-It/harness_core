import type { Context } from "@deepseek-ai/cordis";
import type { SessionId } from "@deepseek-ai/dsh-session";
import type {} from "@deepseek-ai/dsh-session-persistence";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, copyFile, lstat, mkdir, rename, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { stateDirectory } from "./storage.ts";
import { segment } from "./index.ts";

async function child(parent: string, name: string): Promise<string>
{
    const path = join(parent, name);

    try
    {
        await mkdir(path, { mode: 0o700 });
    }
    catch (error)
    {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST")
            throw error;
    }

    // Do not follow a junction or a link into a different directory.
    if (!(await lstat(path)).isDirectory())
        throw new Error(`Invalid log directory: ${path}`);

    return path;
}

export function sessionLogs(ctx: Context, root = stateDirectory)
{
    const pending = new Map<SessionId, Promise<void>>();

    async function snapshot(id: SessionId, flush: boolean): Promise<void>
    {
        const record = ctx.sessionMetadata.get(id);

        if (!record)
            return;

        if (flush)
            await ctx.sessionPersistence.flush();

        const source = (await ctx.sessionPersistence.stat(id))?.location;

        if (source?.kind !== "jsonl")
            return;

        let dir = await child(root, "agents");

        for (const part of [record.tag, record.name, id])
            dir = await child(dir, segment(part, "log"));

        const temporary = join(dir, `.${randomUUID()}.tmp`);

        try
        {
            await copyFile(source.path, temporary, constants.COPYFILE_EXCL);
            await chmod(temporary, 0o600);
            await rename(temporary, join(dir, basename(source.path)));
        }
        finally
        {
            await rm(temporary, { force: true });
        }
    }

    function update(id: SessionId, flush = true): Promise<void>
    {
        // Serialize snapshots so an older turn cannot overwrite the final copy.
        const task = (pending.get(id) ?? Promise.resolve())
            .then(() => snapshot(id, flush))
            .catch(error => ctx.logger.warn(error))
            .finally(() =>
            {
                if (pending.get(id) === task)
                    pending.delete(id);
            });

        pending.set(id, task);

        return task;
    }

    return { update, drain: () => Promise.all(pending.values()) };
}
