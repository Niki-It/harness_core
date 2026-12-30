import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { Ajv } from "ajv";
import { readArguments } from "./arguments.ts";
import { createCore } from "./core.ts";
import { captureLogs } from "./logger.ts";
import { CoreClient } from "./rpc/client.ts";
import { TypecheckError, typecheck, workflowPath } from "./typecheck.ts";
import type { Workflow } from "./types.ts";

function compileSettings(workflow: Workflow)
{
    const schema = workflow.settingsSchema === undefined
        ? { type: "object", properties: {}, additionalProperties: false }
        : workflow.settingsSchema;

    if (!schema || schema.type !== "object" || schema.$async)
        throw new Error("Expected a synchronous object schema");

    const ajv = new Ajv({ useDefaults: true, ownProperties: true, allErrors: true });
    const validate = ajv.compile(schema);

    return { schema, validate, ajv };
}

async function main()
{
    const { path, tag, settings, noRun } = readArguments(process.argv.slice(2));
    const controller = new AbortController();
    const transport = new AbortController();
    const rpc = tag ? new CoreClient(transport.signal) : undefined;
    const finishLogs = rpc && tag ? captureLogs(rpc, tag) : undefined;
    const cancel = () => controller.abort();
    let stage = "file";

    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);

    try
    {
        const file = workflowPath(path);

        stage = "typecheck";
        typecheck(file);

        stage = "import";

        const module = await import(pathToFileURL(file).href);
        const workflow = module.default as Workflow;

        if (
            typeof workflow?.run !== "function" ||
            typeof workflow.name !== "string" ||
            !workflow.name.trim()
        )
            throw new Error("Expected a workflow name and a run method");

        stage = "settings";

        const { schema, validate, ajv } = compileSettings(workflow);

        if (noRun)
        {
            // The last stdout line is reserved for metadata, even if imports log.
            const data = JSON.stringify({ name: workflow.name, schema });
            process.stdout.write("\n" + data + "\n");

            return;
        }

        if (!rpc || !tag)
            throw new Error("Expected a workflow tag");

        if (workflow.name !== basename(file, ".ts"))
            throw new Error("Workflow name must match its filename");

        if (!validate(settings))
            throw new Error("Invalid workflow settings: " + ajv.errorsText(validate.errors));

        controller.signal.throwIfAborted();
        stage = "run";

        await workflow.run({
            settings,
            core: createCore(rpc, tag),
            signal: controller.signal
        });
    }
    catch (error)
    {
        if (controller.signal.aborted)
            return;

        process.exitCode = 1;

        const message = error instanceof Error ? error.message : String(error);

        if (noRun)
        {
            const diagnostics = error instanceof TypecheckError
                ? error.diagnostics
                : [{ message }];

            process.stderr.write("\n" + JSON.stringify({ stage, message, diagnostics }) + "\n");
        }
        else
            console.error(`[${stage}] ${message}`);
    }
    finally
    {
        await finishLogs?.();
        transport.abort();
        process.off("SIGINT", cancel);
        process.off("SIGTERM", cancel);
    }
}

try
{
    await main();
}
catch (error)
{
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
}
