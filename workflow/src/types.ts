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
    readonly settingsSchema?: Readonly<Record<string, unknown>>;

    run(ctx: WorkflowContext): Promise<void>;
}
