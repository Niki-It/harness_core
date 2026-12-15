// Only the MI envelope and selected fields are decoded. Other payloads stay raw.
export type MiRecord =
    | { kind: "result"; token: string; name: string; data: string }
    | { kind: "async"; prefix: string; name: string; data: string }
    | { kind: "stream"; prefix: string; text: string };

export function quoteMi(text: string): string
{
    // JSON's common escapes are also C escapes; other control characters use octal.
    return '"' + text.replace(/["\\\x00-\x1f\x7f]/g, char =>
    {
        if (char === '"' || char === "\\") return "\\" + char;
        return "\\" + char.charCodeAt(0).toString(8).padStart(3, "0");
    }) + '"';
}

export function decodeMi(text: string): string
{
    if (!text.startsWith('"') || !text.endsWith('"'))
        throw new Error("Invalid MI string");

    const bytes: Buffer[] = [];
    const escapes: Record<string, string> = {
        a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v",
        '"': '"', "\\": "\\", "'": "'", "?": "?"
    };
    const body = text.slice(1, -1);
    let offset = 0;

    // Preserve UTF-8 bytes encoded as octal (or hex) by GDB.
    while (offset < body.length)
    {
        const slash = body.indexOf("\\", offset);
        if (slash < 0)
        {
            bytes.push(Buffer.from(body.slice(offset)));
            break;
        }
        bytes.push(Buffer.from(body.slice(offset, slash)));
        offset = slash + 1;
        const octal = /^[0-7]{1,3}/.exec(body.slice(offset));
        const hex = /^x[0-9a-fA-F]+/.exec(body.slice(offset));

        if (octal || hex)
        {
            const part = (octal ?? hex)![0];
            bytes.push(Buffer.from([parseInt(octal ? part : part.slice(1), octal ? 8 : 16)]));
            offset += part.length;
        }
        else
        {
            const char = body[offset++];
            if (char === undefined) throw new Error("Incomplete MI escape");
            bytes.push(Buffer.from(Object.hasOwn(escapes, char) ? escapes[char] : char));
        }
    }
    return Buffer.concat(bytes).toString("utf8");
}

export function parseMi(line: string): MiRecord | undefined
{
    const result = /^(\d+)\^([\w-]+)(?:,(.*))?$/.exec(line);
    if (result)
        return { kind: "result", token: result[1], name: result[2], data: result[3] ?? "" };

    const event = /^\d*([*=+])([\w-]+)(?:,(.*))?$/.exec(line);
    if (event)
        return { kind: "async", prefix: event[1], name: event[2], data: event[3] ?? "" };

    if (/^[~@&]"/.test(line))
        return { kind: "stream", prefix: line[0], text: decodeMi(line.slice(1)) };

    // MI prompt, unstructured target output and vendor diagnostics are not results.
    return undefined;
}

function splitTop(text: string): string[]
{
    const parts: string[] = [];
    let start = 0;
    let depth = 0;
    let quoted = false;

    for (let i = 0; i < text.length; i++)
    {
        const char = text[i];
        if (quoted)
        {
            if (char === "\\") i++;
            else if (char === '"') quoted = false;
        }
        else if (char === '"') quoted = true;
        else if (char === "{" || char === "[") depth++;
        else if (char === "}" || char === "]") depth--;
        else if (char === "," && depth === 0)
        {
            parts.push(text.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(text.slice(start));
    return parts;
}

function rawField(data: string, key: string): string | undefined
{
    const prefix = key + "=";
    return splitTop(data).find(part => part.startsWith(prefix))?.slice(prefix.length);
}

export function miField(data: string, key: string): string | undefined
{
    const raw = rawField(data, key);
    return raw?.startsWith('"') ? decodeMi(raw) : undefined;
}

export function threadState(data: string): "running" | "halted" | "unknown"
{
    const threads = rawField(data, "threads");
    if (!threads?.startsWith("[") || !threads.endsWith("]")) return "unknown";

    const states = splitTop(threads.slice(1, -1)).map(thread =>
        thread.startsWith("{") && thread.endsWith("}")
            ? miField(thread.slice(1, -1), "state")
            : undefined);

    if (states.includes("running")) return "running";
    if (states.every(state => state === "stopped")) return "halted";
    return "unknown";
}

const execution = new Map([
    ["continue", "-exec-continue"], ["c", "-exec-continue"],
    ["interrupt", "-exec-interrupt"],
    ["step", "-exec-step"], ["s", "-exec-step"],
    ["next", "-exec-next"], ["n", "-exec-next"],
    ["finish", "-exec-finish"], ["fin", "-exec-finish"],
    ["stepi", "-exec-step-instruction"], ["si", "-exec-step-instruction"],
    ["nexti", "-exec-next-instruction"], ["ni", "-exec-next-instruction"]
]);

export function prepareCommand(input: string): { mi: string; wait: boolean; raw: boolean }
{
    const command = input.trim();
    if (!command || /[\x00-\x1f\x7f]/.test(command))
        throw new Error("Expected one non-empty GDB command without control characters");

    // This protects common accidental session changes, not a security sandbox.
    const [verb, ...args] = command.split(/ +/);
    const rest = args.join(" ");
    if (/^(?:q(?:u(?:i(?:t)?)?)?|exit|detach|disconnect|target|interpreter-exec)$/.test(verb) ||
        /^(?:-gdb-exit|-target-select|-target-detach|-target-disconnect|-interpreter-exec)$/.test(verb) ||
        (/^(?:set|-gdb-set)$/.test(verb) &&
            /^(?:mi-async|target-async|non-stop|pagination|confirm|auto-load)(?: |$)/.test(rest)))
    {
        throw new Error("Session and transport settings are managed by gdb_session");
    }

    const mapped = execution.get(verb);
    if (mapped && args.length === 0)
        return { mi: mapped, wait: mapped !== "-exec-continue", raw: false };

    if (mapped && /^\d+$/.test(rest) && /^(?:-exec-step|-exec-next)(?:-instruction)?$/.test(mapped))
        return { mi: `${mapped} ${rest}`, wait: true, raw: false };

    if (mapped)
        throw new Error("Use an argument-free execution command or its native MI equivalent");

    if (command.startsWith("-"))
    {
        if (!/^-[a-z][a-z0-9-]*(?: |$)/.test(command)) throw new Error("Invalid MI command");
        return {
            mi: command,
            wait: [...execution.values()].includes(verb) && verb !== "-exec-continue",
            raw: true
        };
    }

    return { mi: `-interpreter-exec console ${quoteMi(command)}`, wait: false, raw: false };
}
