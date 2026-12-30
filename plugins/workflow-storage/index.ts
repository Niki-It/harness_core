import type { Context } from "@deepseek-ai/cordis";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAllocator, directory } from "./tags.ts";
import { createLogs } from "./logs.ts";
import type { LogEntry, WorkflowStorage } from "./types.ts";

export const name = "workflow-storage";

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        workflowStorage: WorkflowStorage;
    }

    interface Events
    {
        "workflow-storage/log"(entry: LogEntry): void;
    }
}

export function apply(ctx: Context): void
{
    const root = fileURLToPath(new URL("../../.dsh/", import.meta.url));
    const runs = join(root, "workflow-runs");
    directory(runs);

    const getTag = createAllocator(root, runs);
    const logs = createLogs(runs, entry => ctx.emit("workflow-storage/log", entry));

    ctx.effect(() => async () =>
    {
        await logs.drain();
    });
    ctx.provide("workflowStorage", { getTag, appendLog: logs.appendLog, getLogs: logs.getLogs });
}
