import { randomUUID } from "node:crypto";
import {
    lstatSync,
    mkdirSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    writeFileSync
} from "node:fs";
import { join } from "node:path";

export function checkTag(tag: string): void
{
    if (
        typeof tag !== "string" || !/^[\p{L}\p{N}_-]+$/u.test(tag) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(tag) ||
        Buffer.byteLength(tag) > 255
    )
        throw new Error("Invalid workflow tag");
}

export function directory(path: string): void
{
    mkdirSync(path, { recursive: true, mode: 0o700 });

    if (!lstatSync(path).isDirectory())
        throw new Error(`Invalid workflow directory: ${path}`);
}

export function createAllocator(root: string, runs: string)
{
    const path = join(root, "workflow-counters.json");
    const next = new Map<string, number>();

    try
    {
        const saved = JSON.parse(readFileSync(path, "utf8"));

        if (!saved || typeof saved !== "object" || Array.isArray(saved))
            throw new Error("Invalid workflow counters");

        for (const [name, value] of Object.entries(saved))
        {
            if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1)
                throw new Error("Invalid workflow counter");

            next.set(name, value);
        }
    }
    catch (error)
    {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
            throw error;
    }

    // Both old reservation files and new directories occupy their number.
    for (const entry of readdirSync(runs))
    {
        const match = /^workflow-(.+)-(\d+)$/.exec(entry);

        if (!match)
            continue;

        const number = Number(match[2]);

        if (Number.isSafeInteger(number))
            next.set(match[1], Math.max(number + 1, next.get(match[1]) ?? 1));
    }

    return async function getTag(name: string): Promise<string>
    {
        if (typeof name !== "string" || !/^[\p{L}\p{N}_-]+$/u.test(name))
            throw new Error("Invalid workflow name");

        // No await in the reservation section. mkdir is exclusive across processes.
        let number = next.get(name) ?? 1;

        while (Number.isSafeInteger(number + 1))
        {
            const tag = `workflow-${name}-${String(number).padStart(3, "0")}`;
            checkTag(tag);

            try
            {
                mkdirSync(join(runs, tag), { mode: 0o700 });
            }
            catch (error)
            {
                if ((error as NodeJS.ErrnoException).code !== "EEXIST")
                    throw error;

                number++;
                continue;
            }

            next.set(name, number + 1);

            const temp = join(root, `.counters-${randomUUID()}.tmp`);

            try
            {
                writeFileSync(temp, JSON.stringify(Object.fromEntries(next), null, 4), {
                    flag: "wx", mode: 0o600, flush: true
                });
                renameSync(temp, path);
            }
            finally
            {
                rmSync(temp, { force: true });
            }

            return tag;
        }

        throw new Error("Workflow run number exhausted");
    };
}
