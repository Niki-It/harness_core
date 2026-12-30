import { randomUUID } from "node:crypto";
import {
    linkSync,
    lstatSync,
    readFileSync,
    readdirSync,
    renameSync,
    rmSync,
    writeFileSync
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkTag } from "../workflow-storage/tags.ts";
import { WorkflowError } from "./errors.ts";

export const root = fileURLToPath(new URL("../../workflow/", import.meta.url));
const directory = join(root, "workflows");

function folder(): string
{
    if (!lstatSync(root).isDirectory() || !lstatSync(directory).isDirectory())
        throw new Error("Invalid workflows directory");

    return directory;
}

export function filename(name: string): string
{
    checkTag(name);
    checkTag(`workflow-${name}-001`);

    return join(folder(), name + ".ts");
}

export function list()
{
    return readdirSync(folder(), { withFileTypes: true })
        .filter(entry => entry.isFile() && entry.name.endsWith(".ts"))
        .map(entry => entry.name.slice(0, -3))
        .filter(name =>
        {
            try
            {
                filename(name);

                return true;
            }
            catch
            {
                return false;
            }
        })
        .sort()
        .map(name => ({ name }));
}

export function existing(name: string): string
{
    const file = filename(name);

    if (
        !lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
        !readdirSync(directory).includes(name + ".ts")
    )
        throw new WorkflowError("file", "Workflow not found or not a regular file");

    return file;
}

export function read(name: string): string
{
    return readFileSync(existing(name), "utf8");
}

export function help(): string
{
    return readFileSync(join(root, "HELP.md"), "utf8");
}

export function remove(name: string): void
{
    rmSync(existing(name));
}

export async function save(
    name: string,
    source: string,
    create: boolean,
    inspect: (path: string) => Promise<unknown>
): Promise<void>
{
    const path = filename(name);
    const previous = create ? undefined : read(name);

    if (create && lstatSync(path, { throwIfNoEntry: false }))
        throw new WorkflowError("file", "Workflow already exists");

    // Keep relative imports valid and hide the draft from workflow_list.
    const temp = join(folder(), `.${randomUUID()}.ts`);
    writeFileSync(temp, source, { flag: "wx", mode: 0o600 });

    try
    {
        await inspect(temp);

        if (!lstatSync(temp).isFile() || readFileSync(temp, "utf8") !== source)
            throw new WorkflowError("file", "Workflow draft changed during validation");

        if (!create && read(name) !== previous)
            throw new WorkflowError("file", "Workflow changed during validation");

        // Exclusive creation must never overwrite a concurrent editor's file.
        if (create)
            linkSync(temp, path);
        else
            renameSync(temp, path);
    }
    finally
    {
        rmSync(temp, { force: true });
    }
}
