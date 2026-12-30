import { pathToFileURL } from "node:url";
import { readArguments } from "./arguments.ts";
import { createCore } from "./core.ts";
import { captureLogs } from "./logger.ts";
import { CoreClient } from "./rpc/client.ts";
import { typecheck, workflowPath } from "./typecheck.ts";
import type { Workflow } from "./types.ts";

async function main(): Promise<void>
{
    const { path, tag, settings } = readArguments(process.argv.slice(2));
    const file = workflowPath(path);
    const controller = new AbortController();
    const rpc = new CoreClient(controller.signal);
    const finishLogs = captureLogs(rpc, tag);
    const cancel = () => controller.abort();

    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);

    try
    {
        typecheck(file);
        const { default: workflow } = 
            await import(pathToFileURL(file).href) as { default: Workflow };

        if (typeof workflow?.run !== "function" || typeof workflow.name !== "string" 
            || !workflow.name.trim())
            throw new Error("Expected a workflow name and a run method");

        controller.signal.throwIfAborted();
        const result = await workflow.run({
            settings,
            core: createCore(rpc, tag),
            signal: controller.signal
        });
        controller.signal.throwIfAborted();

        if (result !== undefined) console.log(result);
    }
    catch (error)
    {
        console.error(error instanceof Error ? error.message : error);
        process.exitCode = 1;
    }
    finally
    {
        await finishLogs();
        controller.abort();
        rpc.close();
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
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
}
