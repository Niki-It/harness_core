import type { Context } from "@deepseek-ai/cordis";
import type { ProjectionDefinition } from "@deepseek-ai/dsh-session-projection";
import { fallbackSessionTitle } from "@deepseek-ai/dsh-session-title";
import { z } from "zod";
import type { StepInfo } from "./api.ts";
import { readMessage } from "./messages.ts";
import { advanceStep, initialStep } from "./step-summary.ts";
import type { StepFold } from "./step-summary.ts";

interface CatalogMetadata
{
    updatedAt: number;
    fallbackTitle: string | null;
}

declare module "@deepseek-ai/dsh-session-projection/types"
{
    interface SessionProjectionMap
    {
        historyStep: StepInfo | null;
        historyCatalog: CatalogMetadata;
    }
}

const stepStatus = z.enum(["running", "completed", "cancelled", "failed"]);
const stepInfo = z.object({
    sessionId: z.string(),
    turnId: z.string(),
    stepId: z.string(),
    description: z.string(),
    status: stepStatus,
    toolCount: z.number().int().nonnegative(),
    startedAt: z.number(),
    finishedAt: z.number().optional()
});

const stepDefinition = {
    key: "historyStep",
    stateVersion: 1,
    stateSchema: z.object({
        sessionId: z.string(),
        step: stepInfo.nullable(),
        outcome: stepStatus.nullable(),
        hasAssistantText: z.boolean()
    }),
    init: header => initialStep(header.id),
    apply: advanceStep,
    wire: {
        viewSchema: stepInfo.nullable(),
        view: state => state.step
    }
} satisfies ProjectionDefinition<"historyStep", StepFold>;

const catalogSchema = z.object({
    updatedAt: z.number(),
    fallbackTitle: z.string().nullable()
});

const catalogDefinition = {
    key: "historyCatalog",
    stateVersion: 1,
    stateSchema: catalogSchema,
    init: header => ({ updatedAt: header.createdAt, fallbackTitle: null }),
    apply(state, event)
    {
        let fallbackTitle = state.fallbackTitle;

        if (!fallbackTitle && event.type === "user/message")
        {
            const message = readMessage(event);
            if (message) fallbackTitle = fallbackSessionTitle(message.content, 5, 40) || null;
        }

        const updatedAt = Math.max(state.updatedAt, event.time);
        if (state.updatedAt === updatedAt && state.fallbackTitle === fallbackTitle) return state;
        return { updatedAt, fallbackTitle };
    },
    wire: {
        viewSchema: catalogSchema,
        view: state => state
    }
} satisfies ProjectionDefinition<"historyCatalog", CatalogMetadata>;

export async function registerProjections(ctx: Context): Promise<void>
{
    await ctx.sessionProjections.register<"historyStep", StepFold>(stepDefinition);
    await ctx.sessionProjections.register<"historyCatalog", CatalogMetadata>(catalogDefinition);
}

export function parseStep(value: unknown): StepInfo | null
{
    return stepInfo.nullable().parse(value);
}
