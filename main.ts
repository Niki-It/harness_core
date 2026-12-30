import { HarnessClient } from "@deepseek-ai/dsh-sdk-client";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));
const cwd = resolve(process.env.CORE_CWD || process.cwd());
const provider = process.env.CORE_PROVIDER || "polza";
const model = process.env.CORE_MODEL || "openai/gpt-6-luna";

const providers = JSON.parse(
    readFileSync(resolve(root, "providers.json"), "utf8")
) as Record<string, {
    apiKeyEnv: string;
    models: { id: string }[];
}>;

function checkModel(providerId: string, modelId: string): void
{
    const config = providers[providerId];

    if (!Object.hasOwn(providers, providerId))
    {
        throw new Error(`Unknown provider: ${providerId}`);
    }

    if (!config.models.some(entry => entry.id === modelId))
    {
        throw new Error(`Unknown model: ${providerId}/${modelId}`);
    }

    if (!process.env[config.apiKeyEnv])
    {
        throw new Error(`Set ${config.apiKeyEnv} in .env`);
    }
}

checkModel(provider, model);

if (process.env.CORE_TITLE_PROVIDER && process.env.CORE_TITLE_MODEL)
{
    checkModel(process.env.CORE_TITLE_PROVIDER, process.env.CORE_TITLE_MODEL);
}

process.env.CORE_PROVIDERS_JSON = JSON.stringify(providers);

function enabled(name: string): boolean
{
    const value = process.env[name];

    if (value === undefined || value === "" || value === "0")
        return false;

    if (value === "1")
        return true;

    throw new Error(`Set ${name} to 0 or 1 in .env`);
}

const web = enabled("CORE_ENABLE_WEB");
const fs = enabled("CORE_ENABLE_FS");
const pwsh = enabled("CORE_ENABLE_PWSH");
const gdb = enabled("CORE_ENABLE_GDB");

const rpc = process.env.CORE_ENABLE_RPC === undefined || enabled("CORE_ENABLE_RPC");

if (rpc &&
    (!process.env.CORE_TOKEN || process.env.CORE_TOKEN.length < 24))
{
    throw new Error("Set a random CORE_TOKEN (at least 24 characters) in .env");
}

const patches = [
    resolve(root, "patch/cordis.patch.yml"),
    resolve(root, "patch/disable.patch.yml")
];

// Optional patches override the disabled baseline, not the other way around.
if (web)
    patches.push(resolve(root, "patch/web.patch.yml"));

if (fs)
    patches.push(resolve(root, "patch/filesystem.patch.yml"));

if (pwsh)
    patches.push(resolve(root, "patch/pwsh.patch.yml"));

if (gdb)
    patches.push(resolve(root, "patch/gdb.patch.yml"));

patches.push(resolve(root, "patch/agents.patch.yml"));
patches.push(resolve(root, "patch/workflow-storage.patch.yml"));
patches.push(resolve(root, "patch/workflow-control.patch.yml"));

if (rpc)
    patches.push(resolve(root, "patch/rpc.patch.yml"));

console.log(`[Core] Tools: web=${web}, fs=${fs}, pwsh=${pwsh}, gdb=${gdb}`);

const client = new HarnessClient({
    profile: "sdk-minimal",
    dshHome: resolve(root, ".dsh"),
    processCwd: cwd,
    initializeTimeoutMs: 30000,
    patches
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
