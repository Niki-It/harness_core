export function getEndpoint(): { host: string; port: number }
{
    const value = process.env.CORE_RPC_PORT?.trim() || "7410";
    const port = Number(value);

    if (
        !/^[0-9]+$/.test(value) ||
        port < 1 ||
        port > 65535
    )
    {
        throw new Error("CORE_RPC_PORT must be an integer from 1 to 65535");
    }

    return { host: "127.0.0.1", port };
}
