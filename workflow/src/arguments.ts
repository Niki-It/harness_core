import { validateRunTag } from "./run-tag.ts";
import { parseArgs } from "node:util";

export function readArguments(args: string[])
{
    const { values, positionals } = parseArgs({
        args,
        options: {
            tag: { type: "string" },
            settings: { type: "string" }
        },
        allowPositionals: true
    });

    const tag = values.tag;
    if (positionals.length !== 1 || !tag)
        throw new Error("Usage: npm start -- workflows/file.ts --tag TAG [--settings JSON]");

    validateRunTag(tag);

    let settings: unknown;
    try
    {
        settings = JSON.parse(values.settings ?? "{}");
    }
    catch
    {
        throw new Error("--settings must contain valid JSON");
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings))
        throw new Error("--settings must be a JSON object");

    return { path: positionals[0], tag, settings: settings as Record<string, unknown> };
}
