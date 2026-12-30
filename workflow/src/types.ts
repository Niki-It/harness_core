import type { Core } from "./core.ts";

export interface WorkflowContext
{
    readonly core: Core;
    readonly args: readonly string[];
    readonly signal: AbortSignal;
}

export interface Workflow
{
    run(ctx: WorkflowContext): Promise<unknown>;
}
