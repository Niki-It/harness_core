import { mkdirSync, openSync, closeSync, writeFileSync, fsyncSync, renameSync,
    readFileSync, rmSync } from "node:fs";

import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

export const stateDirectory = fileURLToPath(new URL("../../.dsh/", import.meta.url));

export function readJson<T>(path: string, fallback: T): T
{
    try
    {
        return JSON.parse(readFileSync(path, "utf8")) as T;
    }
    catch (error)
    {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
            return fallback;

        throw error;
    }
}

// A single Core process owns these files. Never overwrite the previous file in place.
export function writeJson(path: string, value: unknown): void
{
    const directory = dirname(path);
    mkdirSync(directory, { recursive: true });

    const temporary = join(directory, `.tmp-${randomUUID()}`);

    try
    {
        const fd = openSync(temporary, "wx", 0o600);

        try
        {
            writeFileSync(fd, JSON.stringify(value, null, 4), "utf8");
            fsyncSync(fd);
        }
        finally
        {
            closeSync(fd);
        }

        renameSync(temporary, path);
    }
    finally
    {
        rmSync(temporary, { force: true });
    }
}
