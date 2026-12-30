import { pathToFileURL } from "node:url";
import { typecheck, workflowPath } from "./typecheck.ts";
import { CoreClient } from "./rpc/client.ts";
import { reserveRunTag } from "./run-tag.ts";
import { createCore } from "./core.ts";
import type { Workflow } from "./types.ts";

async function main(): Promise<void>
{
    const [path, ...args] = process.argv.slice(2);
    if (!path) throw new Error("Usage: npm start -- workflows/file.ts [args...]");

    const file = workflowPath(path);
    typecheck(file);

    const { default: workflow } = await import(pathToFileURL(file).href) as { default: Workflow };
    if (typeof workflow?.run !== "function")
        throw new Error("Expected a default export with a run method");

    const controller = new AbortController();
    const rpc = new CoreClient(controller.signal);
    const cancel = () => controller.abort();

    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);

    try
    {
        const tag = await reserveRunTag(workflow.name);
        const result = await workflow.run({
            args,
            core: createCore(rpc, tag),
            signal: controller.signal
        });
        controller.signal.throwIfAborted();

        if (result !== undefined) console.log(result);
    }
    catch (error)
    {
        controller.abort();
        throw error;
    }
    finally
    {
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
