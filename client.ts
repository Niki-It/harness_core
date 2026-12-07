import { once } from "node:events";
import { createConnection } from "node:net";
import { createMessageConnection } from "vscode-jsonrpc/node.js";
import { getEndpoint } from "./ipc-endpoint.ts";

const token = process.env.CORE_TOKEN;
const prompt = process.argv.slice(2).join(" ") || "Ответь одним словом: привет";

if (!token)
{
    throw new Error("CORE_TOKEN is required");
}

const socket = createConnection(getEndpoint());

try
{
    await once(socket, "connect");

    const rpc = createMessageConnection(socket, socket);
    const close = () => rpc.dispose();

    socket.once("close", close);
    rpc.onClose(close);
    rpc.onError(close);
    rpc.listen();

    try
    {
        await rpc.sendRequest("rpc/authenticate", { token });

        const result = await rpc.sendRequest<{ response: string }>(
            "agent_create",
            { prompt }
        );

        console.log(result.response);
    }
    finally
    {
        rpc.dispose();
    }
}
catch (error)
{
    console.error("[RPC]", error);
    process.exitCode = 1;
}
finally
{
    socket.destroy();
}
