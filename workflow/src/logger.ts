import { format } from "node:util";
import type { RpcClient } from "./rpc/client.ts";

export function captureLogs(rpc: RpcClient, tag: string)
{
    const methods = ["log", "info", "warn", "error", "debug"] as const;
    const original = new Map<typeof methods[number], typeof console.log>();
    const warn = console.warn.bind(console);
    let queue = Promise.resolve();
    let disabled = false;

    function failed(error: unknown): void
    {
        if (disabled)
            return;

        disabled = true;
        warn("[Workflow] Log delivery stopped:", error instanceof Error ? error.message : error);
    }

    for (const method of methods)
    {
        const print = console[method];
        original.set(method, print);
        console[method] = (...args: unknown[]) =>
        {
            print.apply(console, args);

            if (disabled)
                return;

            try
            {
                const level = method === "log" ? "info" : method;
                const message = format(...args);
                queue = queue.then(async () =>
                {
                    if (!disabled)
                        await rpc.request("workflow_log_append", { tag, level, message });
                }).catch(failed);
            }
            catch (error)
            {
                failed(error);
            }
        };
    }

    return async function finish(): Promise<void>
    {
        for (const [method, print] of original)
            console[method] = print;

        // An unresponsive server must not keep the process open indefinitely.
        const deadline = Promise.withResolvers<void>();
        const timer = setTimeout(() =>
        {
            failed("flush timeout");
            deadline.resolve();
        }, 5000);

        try
        {
            await Promise.race([queue, deadline.promise]);
        }
        finally
        {
            clearTimeout(timer);
        }
    };
}
