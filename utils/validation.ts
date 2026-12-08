import { SessionId } from "@deepseek-ai/dsh-session";

export function validateObject(
    value: unknown,
    ...fields: string[]
): Record<string, unknown>
{
    if (typeof value !== "object" || value === null || Array.isArray(value))
    {
        throw new Error("Expected an object");
    }

    const input = value as Record<string, unknown>;

    for (const key of Object.keys(input))
    {
        if (!fields.includes(key))
        {
            throw new Error(`Unexpected parameter: ${key}`);
        }
    }

    return input;
}

export function validateString(value: unknown, field: string): string
{
    if (typeof value !== "string" || !value.trim() || value.includes("\0"))
    {
        throw new Error(`Expected a non-empty ${field}`);
    }

    return value;
}

export function validateSessionId(value: unknown, field: string): SessionId
{
    const id = validateString(value, field);

    // Prevent path traversal through session identifiers.
    if (id === "." || id === ".." || /[\\/:]/.test(id))
    {
        throw new Error(`Invalid ${field}`);
    }

    return SessionId(id);
}