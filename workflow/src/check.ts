import { typecheck, workflowPath } from "./typecheck.ts";

try
{
    const args = process.argv.slice(2);

    if (args.length > 1)
        throw new Error("Usage: npm run check -- [workflows/file.ts]");

    typecheck(args.length ? workflowPath(args[0]) : undefined);
}
catch (error)
{
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
}
