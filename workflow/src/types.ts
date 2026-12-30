import type { Core } from "./core.ts";

export interface WorkflowContext
{
    readonly core: Core;
    readonly args: readonly string[];
    readonly signal: AbortSignal;
}

export interface Workflow
{
    readonly name: string;
    run(ctx: WorkflowContext): Promise<unknown>;
}
