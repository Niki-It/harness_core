import type { Context } from "@deepseek-ai/cordis";
import type {} from "../workflow-storage/index.ts";
import type { LogLevel } from "../workflow-storage/types.ts";
import { validateObject, validateString } from "../../utils/validation.ts";
import type { RpcService } from "./server.ts";

export function bindWorkflowStorage(ctx: Context, rpc: RpcService): void
{
    const storage = ctx.workflowStorage;

    ctx.effect(() => rpc.register("workflow_log_append", async (request, signal) =>
    {
        signal.throwIfAborted();

        const input = validateObject(request, "tag", "level", "message");
        const tag = validateString(input.tag, "tag");

        if (typeof input.message !== "string")
            throw new Error("Expected a string message");

        const entry = await storage.appendLog(tag, {
            level: input.level as LogLevel,
            message: input.message
        });

        return { seq: entry.seq };
    }));

    ctx.effect(() => rpc.register("workflow_logs", (request, signal) =>
    {
        signal.throwIfAborted();

        const input = validateObject(request, "tag", "after");
        const tag = validateString(input.tag, "tag");

        if (input.after !== undefined && typeof input.after !== "number")
            throw new Error("Expected a numeric after");

        return storage.getLogs(tag, input.after);
    }));

    ctx.on("workflow-storage/log", entry =>
    {
        void rpc.emit("workflow_log", entry).catch(error => ctx.logger.warn(error));
    });
}
