import type { Context } from "@deepseek-ai/cordis";
import { modelSelectionProjectionDefinition } from "@deepseek-ai/dsh-agent";
import type { ModelSelectionProjectionState } from "@deepseek-ai/dsh-agent";
import type { ProjectionDefinition } from "@deepseek-ai/dsh-session-projection";
import { fallbackSessionTitle } from "@deepseek-ai/dsh-session-title";
import { z } from "zod";
import type { StepInfo } from "./types.ts";
import { readMessage } from "./messages.ts";
import { advanceStep, initialStep } from "./step-summary.ts";
import type { StepFold } from "./step-summary.ts";

interface CatalogMetadata
{
    updatedAt: number;
    fallbackTitle: string | null;
    model?: { provider: string; model: string };
}

interface CatalogState
{
    updatedAt: number;
    fallbackTitle: string | null;
    selection: ModelSelectionProjectionState;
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
    tools: z.array(z.object({
        callId: z.string(),
        name: z.string(),
        status: z.enum(["running", "completed", "failed"])
    })),
    startedAt: z.number(),
    finishedAt: z.number().optional()
});

const stepDefinition = {
    key: "historyStep",
    stateVersion: 2,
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
    fallbackTitle: z.string().nullable(),
    model: z.object({ provider: z.string(), model: z.string() }).optional()
});

const catalogDefinition = {
    key: "historyCatalog",
    stateVersion: 2,
    stateSchema: z.object({
        updatedAt: z.number(),
        fallbackTitle: z.string().nullable(),
        selection: modelSelectionProjectionDefinition.stateSchema
    }),
    init: (header, inheritedEventCount) => ({
        updatedAt: header.createdAt,
        fallbackTitle: null,
        selection: modelSelectionProjectionDefinition.init(header, inheritedEventCount)
    }),
    apply(state, event)
    {
        let fallbackTitle = state.fallbackTitle;

        if (!fallbackTitle && event.type === "user/message")
        {
            const message = readMessage(event);

            if (message)
                fallbackTitle = fallbackSessionTitle(message.content, 5, 40) || null;
        }

        const updatedAt = Math.max(state.updatedAt, event.time);
        const selection = modelSelectionProjectionDefinition.apply(state.selection, event);

        if (
            state.updatedAt === updatedAt &&
            state.fallbackTitle === fallbackTitle &&
            state.selection === selection
        )
            return state;

        return { updatedAt, fallbackTitle, selection };
    },
    wire: {
        viewSchema: catalogSchema,
        view: state =>
        {
            // Use the native next-selection semantics, without the live options fallback.
            const model = modelSelectionProjectionDefinition.wire.view(state.selection).next;

            return {
                updatedAt: state.updatedAt,
                fallbackTitle: state.fallbackTitle,
                ...(model ? { model: { provider: model.provider, model: model.model } } : {})
            };
        }
    }
} satisfies ProjectionDefinition<"historyCatalog", CatalogState>;

export async function registerProjections(ctx: Context): Promise<void>
{
    await ctx.sessionProjections.register<"historyStep", StepFold>(stepDefinition);
    await ctx.sessionProjections.register<"historyCatalog", CatalogState>(catalogDefinition);
}

export function parseStep(value: unknown): StepInfo | null
{
    return stepInfo.nullable().parse(value);
}
