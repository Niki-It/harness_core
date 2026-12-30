export type Stage =
    | "file" | "settings" | "typecheck" | "tag" | "spawn"
    | "import" | "timeout" | "stop";

export interface Diagnostic
{
    message: string;
    line?: number;
    column?: number;
    path?: string;
}

export class WorkflowError extends Error
{
    readonly stage: Stage;
    readonly diagnostics: Diagnostic[];

    constructor(stage: Stage, message: string, diagnostics?: Diagnostic[])
    {
        super(message);
        this.stage = stage;
        this.diagnostics = diagnostics ?? [{ message }];
    }
}

export function failure(stage: Stage, error: unknown): WorkflowError
{
    if (error instanceof WorkflowError)
        return error;

    const message = error instanceof Error ? error.message : String(error);

    return new WorkflowError(stage, message);
}
