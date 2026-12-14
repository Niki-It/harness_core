import type { Context } from "@deepseek-ai/cordis";
import { join } from "node:path";
import { readJson, stateDirectory, writeJson } from "./storage.ts";

export const name = "session-ownership";

export interface SessionOwnership
{
    get(agentId: string): string | undefined;
    set(agentId: string, type: string): void;
}

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        sessionOwnership: SessionOwnership;
    }
}

export function createSessionOwnership(path: string): SessionOwnership
{
    const saved = readJson<Record<string, string>>(path, {});
    if (!saved || typeof saved !== "object" || Array.isArray(saved) ||
        Object.values(saved).some(value => typeof value !== "string" || !value.trim()))
        throw new Error("Invalid session ownership file");

    const owners = new Map(Object.entries(saved));

    return {
        get: id => owners.get(id),
        set(id, type)
        {
            if (!id.trim() || !type.trim()) throw new Error("Invalid session ownership");
            const previous = owners.get(id);
            if (previous === type) return;
            if (previous !== undefined) throw new Error(`Session already owned: ${id}`);

            const next = new Map(owners);
            next.set(id, type);
            writeJson(path, Object.fromEntries(next));
            owners.set(id, type);
        }
    };
}

export function apply(ctx: Context): void
{
    ctx.provide("sessionOwnership", createSessionOwnership(
        join(stateDirectory, "session-ownership.json")
    ));
}
