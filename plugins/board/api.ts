export type TaskStatus = "pending" | "running" | "completed" | "failed" | "blocked" | "cancelled" | "interrupted";
export type BoardStatus = "idle" | "running" | "paused" | "stopping";
export type Task = {
    id: number;
    description: string;
    status: TaskStatus;
    result?: string;
};

export type BoardSnapshot = {
    status: BoardStatus;
    tasks: Task[];
    active?: number;
    cleanupError?: string;
};

export type BoardCommand =
    | { type: "list" | "start" | "pause" | "continue" | "stop" | "skip" }
    | { type: "add"; description: string }
    | { type: "edit"; id: number; description: string }
    | { type: "remove" | "retry"; id: number }
    | { type: "move"; id: number; before: number | null };

