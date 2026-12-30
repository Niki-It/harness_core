import { validateRunTag } from "./run-tag.ts";
import { parseArgs } from "node:util";

export function readArguments(args: string[])
{
    const { values, positionals } = parseArgs({
        args,
        options: {
            "no-run": { type: "boolean" },
            tag: { type: "string" },
            settings: { type: "string" }
        },
        allowPositionals: true
    });

    const noRun = values["no-run"] === true;
    const tag = values.tag;

    if (positionals.length !== 1 || (!noRun && !tag))
        throw new Error(
            "Usage: npm start -- workflows/file.ts (--no-run | --tag TAG [--settings JSON])"
        );

    if (noRun && (tag !== undefined || values.settings !== undefined))
        throw new Error("--no-run does not accept --tag or --settings");

    if (tag)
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

    return { path: positionals[0], tag, noRun, settings: settings as Record<string, unknown> };
}
