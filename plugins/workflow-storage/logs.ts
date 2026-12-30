import { appendFile, lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { checkTag, directory } from "./tags.ts";
import type { LogEntry, LogInput } from "./types.ts";

function validate(entry: LogInput): void
{
    if (
        !["debug", "info", "warn", "error"].includes(entry.level) ||
        typeof entry.message !== "string"
    )
        throw new Error("Invalid workflow log entry");
}

export function createLogs(runs: string, publish: (entry: LogEntry) => void)
{
    const pending = new Map<string, Promise<void>>();
    const sequences = new Map<string, number>();

    function enqueue<T>(tag: string, operation: (path: string) => Promise<T>): Promise<T>
    {
        checkTag(tag);

        const key = tag.toLowerCase();
        const task = (pending.get(key) ?? Promise.resolve()).then(async () =>
        {
            const dir = join(runs, tag);
            const path = join(dir, "logs.jsonl");

            try
            {
                if (!(await lstat(dir)).isDirectory())
                    throw new Error("Invalid workflow directory");

                if (!(await lstat(path)).isFile())
                    throw new Error("Invalid workflow log file");
            }
            catch (error)
            {
                if ((error as NodeJS.ErrnoException).code !== "ENOENT")
                    throw error;
            }

            return operation(path);
        });
        const tail = task.then(() => {}, () => {});
        pending.set(key, tail);
        void tail.then(() =>
        {
            if (pending.get(key) === tail)
                pending.delete(key);
        });

        return task;
    }

    async function read(path: string, tag: string): Promise<LogEntry[]>
    {
        let text: string;

        try
        {
            text = await readFile(path, "utf8");
        }
        catch (error)
        {
            if ((error as NodeJS.ErrnoException).code === "ENOENT")
                return [];

            throw error;
        }

        return text.split("\n").filter(Boolean).map((line, index) =>
        {
            const entry: LogEntry = JSON.parse(line);
            validate(entry);

            if (entry.tag !== tag || entry.seq !== index + 1 || !Number.isSafeInteger(entry.time))
                throw new Error(`Invalid workflow log at line ${index + 1}`);

            return entry;
        });
    }

    function appendLog(tag: string, input: LogInput): Promise<LogEntry>
    {
        validate(input);

        const { level, message } = input;

        return enqueue(tag, async path =>
        {
            directory(join(runs, tag));

            const last = sequences.get(tag) ?? (await read(path, tag)).length;
            const entry = { tag, seq: last + 1, time: Date.now(), level, message };
            await appendFile(path, JSON.stringify(entry) + "\n", { mode: 0o600 });
            sequences.set(tag, entry.seq);
            publish(entry);

            return entry;
        });
    }

    function getLogs(tag: string, after = 0): Promise<LogEntry[]>
    {
        if (!Number.isSafeInteger(after) || after < 0)
            throw new Error("Invalid after");

        return enqueue(tag, async path =>
            (await read(path, tag)).filter(entry =>
            entry.seq > after));
    }

    return { appendLog, getLogs, drain: () => Promise.all(pending.values()) };
}
