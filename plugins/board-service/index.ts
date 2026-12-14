import type { Context } from "@deepseek-ai/cordis";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { RpcHandler } from "../rpc/index.ts";
import type {} from "../session-ownership/index.ts";
import type {} from "../board/index.ts";
import type {} from "../agent-execution/index.ts";
import type {} from "../agent-history/service.ts";
import { parseScope } from "./history.ts";
import { stateDirectory } from "../session-ownership/storage.ts";
import { validateObject, validateString } from "../../utils/validation.ts";
import { BoardInstance } from "./service.ts";
import { createBoardStorage, newBoard } from "./storage.ts";
import type { BoardAPI, BoardInfo, BoardCommand } from "./api.ts";
import type { ModelSelection } from "../agents-lifecycle/api.ts";

export const name = "board-service";
export const inject = ["agents", "tools", "rpc", "board", "agentExecution", "sessionOwnership", "agentHistory"];

function integer(value: unknown, field: string, minimum = 0): number
{
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum)
        throw new Error(`Invalid ${field}`);
    return value;
}

function model(value: unknown): ModelSelection
{
    const input = validateObject(value, "provider", "model");
    return { provider: validateString(input.provider, "provider"),
        model: validateString(input.model, "model") };
}

export function parseCommand(value: unknown): BoardCommand
{
    const input = validateObject(value, "type", "id", "description", "before");
    switch (input.type)
    {
        case "list": case "start": case "pause": case "continue": case "stop": case "skip":
            validateObject(value, "type");
            return { type: input.type };
        case "add":
            validateObject(value, "type", "description");
            return { type: "add", description: validateString(input.description, "description") };
        case "edit":
            validateObject(value, "type", "id", "description");
            return { type: "edit", id: integer(input.id, "id", 1),
                description: validateString(input.description, "description") };
        case "remove": case "retry":
            validateObject(value, "type", "id");
            return { type: input.type, id: integer(input.id, "id", 1) };
        case "move":
            validateObject(value, "type", "id", "before");
            return { type: "move", id: integer(input.id, "id", 1),
                before: input.before === null ? null : integer(input.before, "before", 1) };
        default: throw new Error("Unknown board command");
    }
}

export function apply(ctx: Context): void
{
    const storage = createBoardStorage(join(stateDirectory, "boards"));
    const boards = new Map(storage.load().map(record =>
        [record.info.boardId, new BoardInstance(ctx, storage, record)]));
    let closing = false;

    function get(input: Record<string, unknown>): BoardInstance
    {
        const id = validateString(input.boardId, "boardId");
        const board = boards.get(id);
        if (!board) throw new Error(`Board not found: ${id}`);
        return board;
    }

    function register<K extends Exclude<keyof BoardAPI, "on">>(
        method: K, handler: RpcHandler<unknown, Awaited<ReturnType<BoardAPI[K]>>>
    ): void
    {
        ctx.effect(() => ctx.rpc.register<unknown, Awaited<ReturnType<BoardAPI[K]>>>(
            method, (request, signal) =>
            {
                signal.throwIfAborted();
                if (closing) throw new Error("Board service is closing");
                return handler(request, signal);
            }
        ));
    }

    register("board_create", async (request, signal) =>
    {
        const input = validateObject(request, "title", "cwd", "architectModel", "workerModel");
        const cwd = resolve(validateString(input.cwd, "cwd"));
        const title = validateString(input.title, "title");
        const architectModel = model(input.architectModel);
        const workerModel = model(input.workerModel);
        if (!(await stat(cwd)).isDirectory()) throw new Error(`Not a directory: ${cwd}`);
        signal.throwIfAborted();
        if (closing) throw new Error("Board service is closing");
        const now = Date.now();
        const info: BoardInfo = {
            boardId: randomUUID(), title, cwd, architectModel, workerModel,
            revision: 1, status: "idle", architectStatus: "offline", architectBusy: false, tasks: [],
            createdAt: now, updatedAt: now, archived: false
        };
        const record = newBoard(info);
        storage.save(record);
        boards.set(info.boardId, new BoardInstance(ctx, storage, record));
        void ctx.rpc.emit("board_updated", info).catch(error => ctx.logger.warn(error));
        return info;
    });
    register("board_list", request =>
    {
        if (request !== undefined && request !== null) validateObject(request);
        return [...boards.values()].map(board => board.info())
            .sort((a, b) => b.updatedAt - a.updatedAt || a.boardId.localeCompare(b.boardId));
    });
    register("board_get", request => get(validateObject(request, "boardId")).info());
    register("board_command", request =>
    {
        const input = validateObject(request, "boardId", "command", "expectedRevision");
        const revision = input.expectedRevision === undefined ? undefined :
            integer(input.expectedRevision, "expectedRevision");
        return get(input).command(parseCommand(input.command), revision);
    });
    register("board_send", request =>
    {
        const input = validateObject(request, "boardId", "prompt");
        return get(input).send(validateString(input.prompt, "prompt"));
    });
    register("board_messages", request =>
    {
        const input = validateObject(request, "boardId", "afterSequence");
        const after = input.afterSequence === undefined ? 0 :
            integer(input.afterSequence, "afterSequence");
        return get(input).messages(after);
    });
    register("board_archive", request => get(validateObject(request, "boardId")).archive());

    register("board_steps", (request, signal) =>
    {
        const input = validateObject(request, "boardId", "scope");
        return get(input).steps(parseScope(input.scope), signal);
    });
    register("board_step_get", (request, signal) =>
    {
        const input = validateObject(request, "boardId", "scope", "stepId");
        return get(input).step(parseScope(input.scope), validateString(input.stepId, "stepId"), signal);
    });

    ctx.effect(() => ctx.agentHistory.onStep(step =>
    {
        if (closing || ctx.sessionOwnership.get(step.sessionId) !== "board") return;
        for (const board of boards.values()) board.historyUpdated(step);
    }));

    ctx.effect(() => async () =>
    {
        closing = true;
        const results = await Promise.allSettled([...boards.values()].map(board => board.close()));
        for (const result of results)
            if (result.status === "rejected") ctx.logger.warn(result.reason);
    });
}
