import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

// Run numbers survive cleanup of the human-readable log copies.
export async function reserveRunTag(
    name: string,
    root = resolve(import.meta.dirname, "../../.dsh")
): Promise<string>
{
    if (typeof name !== "string" || !/^[\p{L}\p{N}_-]+$/u.test(name))
        throw new Error("Workflow name must contain only letters, digits, _ or -");

    const prefix = `workflow-${name}-`;
    const directory = join(root, "workflow-runs");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(directory)).isDirectory())
        throw new Error("Invalid workflow-runs directory");

    let last = 0;
    for (const entry of await readdir(directory))
    {
        if (!entry.startsWith(prefix)) continue;
        const suffix = entry.slice(prefix.length);
        if (/^\d+$/.test(suffix) && Number.isSafeInteger(Number(suffix)))
            last = Math.max(last, Number(suffix));
    }

    // Exclusive creation also covers concurrent runners that saw the same maximum.
    while (Number.isSafeInteger(++last))
    {
        const tag = prefix + String(last).padStart(3, "0");
        try
        {
            await writeFile(join(directory, tag), "", { flag: "wx", mode: 0o600 });
            return tag;
        }
        catch (error)
        {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
    }

    throw new Error("Workflow run number exhausted");
}
