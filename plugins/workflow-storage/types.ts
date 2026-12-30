export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogInput
{
    level: LogLevel;
    message: string;
}

export interface LogEntry extends LogInput
{
    tag: string;
    seq: number;
    time: number;
}

export interface WorkflowStorage
{
    getTag(name: string): Promise<string>;
    appendLog(tag: string, entry: LogInput): Promise<LogEntry>;
    getLogs(tag: string, after?: number): Promise<LogEntry[]>;
}
