import { HarnessClient } from "@deepseek-ai/dsh-sdk-client";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const cwd = resolve(process.env.CORE_CWD || process.cwd());
const provider = process.env.CORE_PROVIDER || "polza";
const model = process.env.CORE_MODEL || "openai/gpt-6-luna";

if (!process.env.POLZA_API_KEY)
{
    throw new Error("Set POLZA_API_KEY in .env");
}

if (!process.env.CORE_TOKEN || process.env.CORE_TOKEN.length < 24)
{
    throw new Error("Set a random CORE_TOKEN (at least 24 characters) in .env");
}

const client = new HarnessClient({
    profile: "sdk-minimal",
    dshHome: resolve(root, ".dsh"),
    processCwd: cwd,
    initializeTimeoutMs: 30000,
    patches: [
        resolve(root, "patch/cordis.patch.yml"),
        resolve(root, "patch/disable.patch.yml"),

        ...(process.env.CORE_ENABLE_FS === "true"
            ? [resolve(root, "patch/filesystem.patch.yml")]
            : []),

        ...(process.env.CORE_ENABLE_PWSH === "true"
            ? [resolve(root, "patch/pwsh.patch.yml")]
            : []),

        ...(process.env.CORE_ENABLE_WEB === "true"
            ? [resolve(root, "patch/web.patch.yml")]
            : []),

        resolve(root, "patch/rpc.patch.yml")
        
    ]
});

const stop = new AbortController();
const onStop = () => stop.abort();

process.once("SIGINT", onStop);
process.once("SIGTERM", onStop);

try
{
    await client.initialize({
        cwd,
        provider,
        model,
        approvalRequests: false
    });

    console.log("[Core] Initialized");

    if (!stop.signal.aborted)
    {
        await new Promise<void>(done =>
        {
            stop.signal.addEventListener("abort", () => done(), { once: true });
        });
    }
}
catch (error)
{
    console.error("[Core]", error);
    process.exitCode = 1;
}
finally
{
    try
    {
        await client.close();
        console.log("[Core] Stopped");
    }
    catch (error)
    {
        console.error("[Core] Shutdown failed", error);
        process.exitCode = 1;
    }
    finally
    {
        process.removeListener("SIGINT", onStop);
        process.removeListener("SIGTERM", onStop);
    }
}
