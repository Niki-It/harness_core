import type { Context } from "@deepseek-ai/cordis";
import { join } from "node:path";
import { readJson, stateDirectory, writeJson } from "./storage.ts";
import { validateString } from "../../utils/validation.ts";

export const name = "session-metadata";

export interface SessionMetadata
{
    readonly name: string;
    readonly tag: string;
    readonly toolTags: readonly string[];
    readonly systemPrompt?: string;
}

export interface SessionMetadataService
{
    get(sessionId: string): SessionMetadata | undefined;
    has(sessionId: string): boolean;
    create(sessionId: string, record: SessionMetadata): void;
}

declare module "@deepseek-ai/cordis"
{
    interface Context
    {
        sessionMetadata: SessionMetadataService;
    }
}

// One portable directory component, including on Windows.
export function segment(value: unknown, field: string): string
{
    const text = validateString(value, field);

    if (
        text !== text.trim() || /[<>:"/\\|?*\x00-\x1f]|\.$/u.test(text) ||
        /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(text) ||
        Buffer.byteLength(text) > 255
    )
        throw new Error(`Invalid ${field} directory name`);

    return text;
}

export function parseMetadata(value: Record<string, unknown>): SessionMetadata
{
    const tags = value.toolTags === undefined ? [] : value.toolTags;

    if (!Array.isArray(tags))
        throw new Error("Expected an array of tool_tags");

    return Object.freeze({
        name: segment(value.name === undefined ? "agent" : value.name, "name"),
        tag: segment(value.tag === undefined ? "standalone" : value.tag, "tag"),
        toolTags: Object.freeze([...new Set(tags.map(item => validateString(item, "tool_tags")))]),
        systemPrompt: value.systemPrompt === undefined
            ? undefined
            : validateString(value.systemPrompt, "systemPrompt")
    });
}

export function createSessionMetadata(directory: string): SessionMetadataService
{
    const path = join(directory, "session-metadata.json");
    const saved = readJson<Record<string, unknown>>(path, {});

    if (!saved || typeof saved !== "object" || Array.isArray(saved))
        throw new Error("Invalid session metadata file");

    const sessions = new Map<string, SessionMetadata>();

    for (const [id, value] of Object.entries(saved))
    {
        if (!value || typeof value !== "object" || Array.isArray(value))
            throw new Error("Invalid session metadata");

        // Untagged legacy records remain on disk outside the active registry.
        if (!("tag" in value) && !("name" in value))
            continue;

        sessions.set(segment(id, "sessionId"), parseMetadata({ ...value }));
    }

    return {
        get: id => sessions.get(id),
        has: id => sessions.has(id),
        create(id, record)
        {
            segment(id, "sessionId");

            if (Object.hasOwn(saved, id))
                throw new Error(`Duplicate session: ${id}`);

            const entry = parseMetadata({ ...record });
            writeJson(path, { ...saved, [id]: entry });
            Object.defineProperty(saved, id, { value: entry, enumerable: true });
            sessions.set(id, entry);
        }
    };
}

export function apply(ctx: Context): void
{
    ctx.provide("sessionMetadata", createSessionMetadata(stateDirectory));
}
