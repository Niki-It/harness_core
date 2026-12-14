import type { Context } from "@deepseek-ai/cordis";
import { SessionId } from "@deepseek-ai/dsh-session";
import type { StepInfo, ToolInfo, ToolExecution } from "../agent-history/api.ts";
import type {} from "../agent-history/service.ts";
import { validateObject, validateString } from "../../utils/validation.ts";
import type {
    BoardExecutionScope, BoardStepInfo, BoardStepDetails, BoardStepEvent,
    BoardToolInfo, BoardToolExecution
} from "./api.ts";
import type { StoredBoard } from "./storage.ts";

interface Source
{
    id: string;
    prefix: string;
}

export function parseScope(value: unknown): BoardExecutionScope
{
    const scope = validateObject(value, "role", "executionId");
    if (scope.role === "architect")
    {
        validateObject(value, "role");
        return { role: "architect" };
    }
    if (scope.role === "worker")
    {
        return { role: "worker", executionId: validateString(scope.executionId, "executionId") };
    }
    throw new Error("Invalid board execution scope");
}

function hasAttempt(record: StoredBoard, executionId: string): boolean
{
    return record.info.tasks.some(task => task.attempts.some(
        attempt => attempt.executionId === executionId
    ));
}

// The ordinal is stable because architect session references are append-only.
// A Worker attempt has at most one native session. No native ID is serialized.
function sources(record: StoredBoard, scope: BoardExecutionScope): Source[]
{
    if (scope.role === "architect")
        return record.sessions.architects.map((id, i) => ({ id, prefix: `s${i + 1}/` }));

    if (!hasAttempt(record, scope.executionId)) throw new Error("Board execution not found");
    const id = Object.hasOwn(record.sessions.workers, scope.executionId)
        ? record.sessions.workers[scope.executionId] : undefined;
    return id ? [{ id, prefix: "s1/" }] : [];
}

function toolInfo(tool: ToolInfo, step: StepInfo): BoardToolInfo
{
    return {
        callId: tool.callId,
        name: tool.name,
        status: tool.status === "running" && step.status !== "running"
            ? "interrupted" : tool.status
    };
}

function summary(step: StepInfo, source: Source): BoardStepInfo
{
    // The standalone description is a preview of assistant text. In a board
    // this could be an internal request or response, so only show tool names.
    const names = [...new Set(step.tools.map(tool => tool.name))].join(", ");
    return {
        stepId: source.prefix + step.stepId,
        turnId: source.prefix + step.turnId,
        description: names ? names.slice(0, 120) : "Model response",
        status: step.status,
        toolCount: step.tools.length,
        tools: step.tools.map(tool => toolInfo(tool, step)),
        startedAt: step.startedAt,
        ...(step.finishedAt === undefined ? {} : { finishedAt: step.finishedAt })
    };
}

// Expose payloads of ordinary workspace tools, not arbitrary future plugins.
// Internal communication tools are deliberately absent from this allowlist.
const visibleTools = new Set([
    "read", "read_file", "write", "write_file", "edit", "edit_file",
    "glob", "grep", "search", "list", "list_files", "ls", "find",
    "search_files", "list_directory", "fs_read", "fs_write", "fs_edit",
    "fs_glob", "fs_grep", "apply_patch", "pwsh", "powershell", "bash",
    "shell", "exec", "terminal", "web_search", "web_fetch"
]);

// Conservative whole-payload suppression for obvious credential material and
// private Harness storage. This is not a general-purpose secret scanner.
const sensitive = [
    /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization|cookie|core_token)["']?\s*[:=]/i,
    /\bbearer\s+\S+|-----BEGIN [^-]*PRIVATE KEY-----/i,
    /(?:^|[\\/\s"'])\.(?:env|dsh)(?:[.\\/\s"']|$)/i,
    /\b(?:id_rsa|id_ed25519|session-ownership\.json)\b/i,
    /(?:\bprintenv\b|\bGet-ChildItem\s+(?:-Path\s+)?Env:|\bprocess\.env|\$env:)/i
];

function containsPrivate(value: string, privateIds: string[]): boolean
{
    return sensitive.some(pattern => pattern.test(value)) ||
        privateIds.some(id => value.includes(id));
}

function resultText(value: unknown): string | undefined
{
    if (typeof value !== "object" || !value || !("message" in value)) return;
    const message = value.message;
    if (typeof message !== "object" || !message || !("content" in message) ||
        !Array.isArray(message.content)) return;

    // Do not export native message IDs, source, error internals or binary blocks.
    return message.content.flatMap((block: unknown) =>
    {
        if (typeof block !== "object" || !block || !("type" in block) ||
            block.type !== "text" || !("text" in block) || typeof block.text !== "string")
            return [];
        return [block.text];
    }).join("\n");
}

function toolDetails(
    tool: ToolExecution,
    step: StepInfo,
    privateIds: string[]
): BoardToolExecution
{
    const info = toolInfo(tool, step);
    const result = resultText(tool.result);
    const hidden = !visibleTools.has(tool.name) || containsPrivate(tool.arguments, privateIds) ||
        (result !== undefined && containsPrivate(result, privateIds));
    return {
        ...info,
        arguments: hidden ? "[redacted]" : tool.arguments,
        ...(hidden ? { redacted: true as const } : result === undefined ? {} : { result }),
        startedAt: tool.startedAt,
        ...(tool.finishedAt === undefined ? {} : { finishedAt: tool.finishedAt })
    };
}

export async function boardSteps(
    ctx: Context,
    record: StoredBoard,
    scope: BoardExecutionScope,
    signal: AbortSignal
): Promise<BoardStepInfo[]>
{
    const result: BoardStepInfo[] = [];
    for (const source of sources(record, scope))
    {
        signal.throwIfAborted();
        if (ctx.sessionOwnership.get(source.id) !== "board") continue;
        try
        {
            const steps = await ctx.agentHistory.steps(SessionId(source.id), signal);
            for (const step of steps ?? []) result.push(summary(step, source));
        }
        catch (error)
        {
            signal.throwIfAborted();
            ctx.logger.warn(error);
            throw new Error("Board history read failed");
        }
    }
    return result;
}

export async function boardStep(
    ctx: Context,
    record: StoredBoard,
    scope: BoardExecutionScope,
    stepId: string,
    signal: AbortSignal
): Promise<BoardStepDetails>
{
    const source = sources(record, scope).find(item => stepId.startsWith(item.prefix));
    const id = source && stepId.slice(source.prefix.length);
    if (!source || !id || !/^\d+:\d+$/.test(id) ||
        ctx.sessionOwnership.get(source.id) !== "board")
        throw new Error("Board step not found");

    let step;
    try
    {
        step = await ctx.agentHistory.step(SessionId(source.id), id, signal);
    }
    catch (error)
    {
        signal.throwIfAborted();
        ctx.logger.warn(error);
        throw new Error("Board history read failed");
    }
    if (!step) throw new Error("Board step not found");
    const privateIds = [...record.sessions.architects, ...Object.values(record.sessions.workers)];
    return {
        ...summary(step, source),
        tools: step.tools.map(tool => toolDetails(tool, step, privateIds))
    };
}

export function boardStepEvent(record: StoredBoard, step: StepInfo): BoardStepEvent | undefined
{
    const index = record.sessions.architects.indexOf(step.sessionId);
    const boardId = record.info.boardId;
    if (index >= 0)
    {
        return {
            boardId, scope: { role: "architect" },
            step: summary(step, { id: step.sessionId, prefix: `s${index + 1}/` })
        };
    }
    const executionId = Object.entries(record.sessions.workers).find(
        ([id, session]) => session === step.sessionId && hasAttempt(record, id)
    )?.[0];
    if (executionId === undefined) return;
    return {
        boardId, scope: { role: "worker", executionId },
        step: summary(step, { id: step.sessionId, prefix: "s1/" })
    };
}
