import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import ts from "typescript";

const root = resolve(import.meta.dirname, "..");
const configPath = resolve(root, "tsconfig.json");
const typesPath = resolve(root, "src/types.ts");

export function workflowPath(path: string): string
{
    const directory = realpathSync(resolve(root, "workflows"));
    const file = realpathSync(resolve(root, path));
    const name = relative(directory, file);

    if (
        isAbsolute(name) ||
        name.startsWith(".." + sep) ||
        !name.endsWith(".ts") ||
        name.endsWith(".d.ts") ||
        !statSync(file).isFile()
    )
        throw new Error("Expected a .ts file inside workflows/");

    return file;
}

export class TypecheckError extends Error
{
    readonly diagnostics: { message: string; line?: number; column?: number }[];

    constructor(message: string, errors: readonly ts.Diagnostic[])
    {
        super(message);
        this.diagnostics = errors.map(error =>
        {
            const message = ts.flattenDiagnosticMessageText(error.messageText, "\n");

            if (!error.file || error.start === undefined)
                return { message };

            const position = error.file.getLineAndCharacterOfPosition(error.start);

            return {
                message,
                line: position.line + 1,
                column: position.character + 1
            };
        });
    }
}

function report(diagnostics: readonly ts.Diagnostic[]): void
{
    const errors = diagnostics.filter(item => item.category === ts.DiagnosticCategory.Error);

    if (!errors.length)
        return;

    const message = ts.formatDiagnostics(errors, {
        getCanonicalFileName: name => name,
        getCurrentDirectory: () => root,
        getNewLine: () => "\n"
    });

    throw new TypecheckError(message.trimEnd(), errors);
}

function exported(program: ts.Program, path: string, name: string)
{
    const file = program.getSourceFile(path);

    if (!file)
        return;

    const checker = program.getTypeChecker();
    const module = checker.getSymbolAtLocation(file);

    if (!module)
        return;

    const symbol = checker.getExportsOfModule(module).find(item => item.name === name);

    if (!symbol)
        return;

    return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

export function typecheck(file?: string): void
{
    const config = ts.readConfigFile(configPath, ts.sys.readFile);

    if (config.error)
        report([config.error]);

    // Keep other scenarios out of this program, including unfinished drafts.
    const parsed = ts.parseJsonConfigFileContent(
        { ...config.config, include: ["src/**/*.ts"] },
        ts.sys,
        root,
        { noEmit: true },
        configPath
    );
    report(parsed.errors);

    const program = ts.createProgram({
        rootNames: file ? [typesPath, file] : parsed.fileNames,
        options: parsed.options
    });

    report(ts.getPreEmitDiagnostics(program));

    if (!file)
        return;

    const checker = program.getTypeChecker();
    const contract = exported(program, typesPath, "Workflow");
    const entry = exported(program, file, "default");

    if (!contract)
        throw new Error("Missing Workflow interface in src/types.ts");

    if (!entry || !(entry.flags & ts.SymbolFlags.Value))
        throw new Error(`${file}: expected a default value export`);

    const actual = checker.getTypeOfSymbol(entry);
    const expected = checker.getDeclaredTypeOfSymbol(contract);

    if (
        actual.flags & (ts.TypeFlags.Any | ts.TypeFlags.Never) ||
        !checker.isTypeAssignableTo(actual, expected)
    )
        throw new Error(`${file}: default export must define name and run(ctx): Promise<void>`);
}
