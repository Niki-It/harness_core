import type { StepInfo, ToolInfo, ToolExecution } from "../agent-history/api.js";
import type { ModelSelection } from "../agents-lifecycle/api.js";

import type { BoardCommand, BoardStatus, TaskStatus } from "../board/api.js";
export type { BoardCommand, BoardStatus, TaskStatus } from "../board/api.js";

export interface TaskAttempt
{
    executionId: string;
    status: TaskStatus;
    startedAt: number;
    finishedAt?: number;
    result?: string;
}

export interface TaskInfo
{
    id: number;
    description: string;
    status: TaskStatus;
    result?: string;
    attempts: TaskAttempt[];
}

export interface BoardInfo
{
    boardId: string;
    title: string;
    cwd: string;
    revision: number;
    status: BoardStatus;
    architectModel: ModelSelection;
    workerModel: ModelSelection;
    architectStatus: "offline" | "idle" | "running";
    architectBusy: boolean;
    tasks: TaskInfo[];
    activeTaskId?: number;
    createdAt: number;
    updatedAt: number;
    archived: boolean;
    error?: string;
}

export interface BoardMessage
{
    boardId: string;
    sequence: number;
    timestamp: number;
    role: "user" | "assistant" | "system";
    content: string;
}

export interface CreateBoardRequest
{
    title: string;
    cwd: string;
    architectModel: ModelSelection;
    workerModel: ModelSelection;
}

export interface BoardRequest
{
    boardId: string;
}

export interface BoardCommandRequest extends BoardRequest
{
    command: BoardCommand;
    expectedRevision?: number;
}

export interface BoardSendRequest extends BoardRequest
{
    prompt: string;
}

export interface BoardMessagesRequest extends BoardRequest
{
    afterSequence?: number;
}

export type BoardCommandResponse =
    | { ok: true; board: BoardInfo }
    | { ok: false; error: string; board: BoardInfo };

export type BoardExecutionScope =
    | { role: "architect" }
    | { role: "worker"; executionId: string };

export type BoardToolStatus = ToolInfo["status"] | "interrupted";
export type BoardToolInfo = Omit<ToolInfo, "status"> & { status: BoardToolStatus };
export type BoardToolExecution = Omit<ToolExecution, "status"> & {
    status: BoardToolStatus;
    redacted?: true;
};

export type BoardStepInfo = Omit<StepInfo, "sessionId" | "tools"> & {
    tools: BoardToolInfo[];
};
export type BoardStepDetails = Omit<BoardStepInfo, "tools"> & {
    tools: BoardToolExecution[];
};

export interface BoardStepsRequest extends BoardRequest
{
    scope: BoardExecutionScope;
}

export interface BoardStepRequest extends BoardStepsRequest
{
    stepId: string;
}

export interface BoardStepEvent extends BoardStepsRequest
{
    step: BoardStepInfo;
}

export interface BoardEvents
{
    board_updated: BoardInfo;
    board_message: BoardMessage;
    board_step_updated: BoardStepEvent;
}

export interface BoardAPI
{
    board_create(request: CreateBoardRequest): Promise<BoardInfo>;
    board_list(): Promise<BoardInfo[]>;
    board_get(request: BoardRequest): Promise<BoardInfo>;
    board_command(request: BoardCommandRequest): Promise<BoardCommandResponse>;
    board_send(request: BoardSendRequest): Promise<{ accepted: true }>;
    board_messages(request: BoardMessagesRequest): Promise<BoardMessage[]>;
    board_archive(request: BoardRequest): Promise<BoardInfo>;
    board_steps(request: BoardStepsRequest): Promise<BoardStepInfo[]>;
    board_step_get(request: BoardStepRequest): Promise<BoardStepDetails>;

    on<K extends keyof BoardEvents>(event: K, handler: (data: BoardEvents[K]) => void): () => void;
}
