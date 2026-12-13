import { createConnection } from "node:net";
import { once } from "node:events";
import { createMessageConnection } from "vscode-jsonrpc/node.js";
import { getEndpoint } from "./ipc-endpoint.ts";

const token = process.env.CORE_TOKEN;
if (!token) throw new Error("Set CORE_TOKEN in .env");

const socket = createConnection(getEndpoint());
let connection: ReturnType<typeof createMessageConnection> | undefined;

try
{
    await once(socket, "connect");
    connection = createMessageConnection(socket, socket);
    connection.listen();

    await connection.sendRequest("rpc/authenticate", { token });
    const { result, next, sessionId } = await connection.sendRequest<{
        result: { answer: number };
        next: { answer: number };
        sessionId: string;
    }>("behavior_demo", {});

    console.log(result);
    console.log(next);
    console.log("Session:", sessionId);
}
finally
{
    connection?.dispose();
    socket.destroy();
}
