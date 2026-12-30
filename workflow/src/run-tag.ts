export function validateRunTag(tag: string): void
{
    if (
        !/^[\p{L}\p{N}_-]+$/u.test(tag) ||
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(tag) ||
        Buffer.byteLength(tag) > 255
    )
        throw new Error("Invalid workflow tag");
}
