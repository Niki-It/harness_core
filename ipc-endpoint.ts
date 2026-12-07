import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

export function getEndpoint(): string
{
    const user = createHash("sha256")
        .update(homedir())
        .digest("hex")
        .slice(0, 12);

    if (process.platform === "win32")
    {
        return `\\\\.\\pipe\\harness-core-${user}`;
    }

    return join(tmpdir(), `harness-core-${user}`, "rpc.sock");
}
