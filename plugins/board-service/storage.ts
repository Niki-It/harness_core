import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { BoardCheckpoint } from "../board/board.ts";
import { readJson, writeJson } from "../session-ownership/storage.ts";
import type { BoardInfo, BoardMessage } from "./api.ts";

export interface StoredBoard
{
    version: 1;
    info: BoardInfo;
    checkpoint: BoardCheckpoint;
    messages: BoardMessage[];
    // Private references to native session logs; never returned over the Board RPC.
    sessions: { architects: string[]; workers: Record<string, string> };
}

export function newBoard(info: BoardInfo): StoredBoard
{
    return {
        version: 1,
        info,
        checkpoint: { snapshot: { status: "idle", tasks: [] }, sequence: 0, executionSequence: 0 },
        messages: [],
        sessions: { architects: [], workers: {} }
    };
}

export function recover(record: StoredBoard): StoredBoard
{
    const next = structuredClone(record);
    const { info, checkpoint } = next;
    const snapshot = checkpoint.snapshot;
    let changed = info.architectBusy !== false || info.architectStatus !== "offline" ||
        snapshot.active !== undefined ||
        snapshot.status === "running" || snapshot.status === "stopping" ||
        snapshot.cleanupError !== undefined;
    const now = Date.now();

    for (const task of snapshot.tasks)
    {
        if (task.status !== "running") continue;
        changed = true;
        task.status = "interrupted";
        task.result = "Core restarted during execution. Check existing changes before retrying.";
        const publicTask = info.tasks.find(item => item.id === task.id)!;
        publicTask.status = task.status;
        publicTask.result = task.result;
        const attempt = publicTask.attempts.at(-1);
        if (attempt?.status === "running")
        {
            attempt.status = task.status;
            attempt.finishedAt = now;
            attempt.result = task.result;
        }
        snapshot.status = "paused";
    }

    if (!changed) return record;
    if (snapshot.status === "running" || snapshot.status === "stopping")
        snapshot.status = "paused";
    delete snapshot.active;
    delete snapshot.cleanupError;
    delete info.activeTaskId;
    delete info.error;
    info.architectStatus = "offline";
    info.architectBusy = false;
    info.status = snapshot.status;
    info.revision++;
    info.updatedAt = now;
    return next;
}

export function createBoardStorage(directory: string)
{
    mkdirSync(directory, { recursive: true });
    const path = (id: string) => join(directory, `${id}.json`);

    function save(record: StoredBoard): void
    {
        writeJson(path(record.info.boardId), record);
    }

    function load(): StoredBoard[]
    {
        const records: StoredBoard[] = [];
        for (const file of readdirSync(directory))
        {
            if (!file.endsWith(".json")) continue;
            const record = readJson<StoredBoard | null>(join(directory, file), null);
            if (!record || record.version !== 1 || !record.info ||
                file !== `${record.info.boardId}.json` || !record.checkpoint?.snapshot ||
                !Array.isArray(record.checkpoint.snapshot.tasks) ||
                !Array.isArray(record.info.tasks) || !Array.isArray(record.messages) ||
                !Array.isArray(record.sessions?.architects) || !record.sessions?.workers ||
                !Number.isSafeInteger(record.checkpoint.sequence) ||
                !Number.isSafeInteger(record.checkpoint.executionSequence))
                throw new Error(`Invalid board file: ${file}`);
            const recovered = recover(record);
            if (recovered !== record) save(recovered);
            records.push(recovered);
        }
        return records;
    }

    return { load, save };
}

export type BoardStorage = ReturnType<typeof createBoardStorage>;
