import type { Core } from "./core.ts";

export interface WorkflowContext
{
    readonly core: Core;
    readonly settings: Readonly<Record<string, unknown>>;
    readonly signal: AbortSignal;
}

export interface Workflow
{
    readonly name: string;
    run(ctx: WorkflowContext): Promise<unknown>;
}
