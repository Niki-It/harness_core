# Structured result schemas

Development-time generator for AgentExecution. No runtime reflection, special
TypeScript compilation, global schema registry or plugin dependency is needed.

## Marking types

In a file included by the root `tsconfig.json`, put `@generateSchema` on a
named, exported, top-level `type` or `interface`.

```typescript
/** @generateSchema */
export type Answer = {
    answer: number;
};
```

For generics, mark a concrete alias, not the generic declaration:

```typescript
/** @generateSchema */
export type WorkerDecision = AgentDecision<"architect", WorkerOutcome>;
```

Prefer independent type modules (for example `types.ts`) that do not import
schema outputs. This avoids a dependency on generated files during first
creation or when adding new marked types. Do not mark the nested types unless
they themselves are also needed as standalone outputs.

## Generate and use

```sh
npm run schemas:generate
```

For `plugins/my-plugin/types.ts`, the output is
`plugins/my-plugin/types.schema.generated.ts`. Each marked type has a named
export ending in `Output`, e.g. `AnswerOutput`.

```typescript
import { AnswerOutput } from "./types.schema.generated.ts";

const behavior = ctx.agentExecution.createBehavior(agent, {
    encode: (input: Task) => input.task,
    output: AnswerOutput
});
```

The result type is inferred from the generated contract. AgentExecution uses
its existing `value` tool envelope; Behavior returns the unwrapped value.
Only generated output contracts are supported.

## Updating

Run `npm run schemas:generate` after changing any marked type or one of its
transitive dependencies. Commit generated files along with their sources.

`npm run schemas:check` regenerates in memory and exits nonzero if any generated
file is missing, outdated, or no longer needed. It does not write or delete
files. `npm run check` remains the normal TypeScript type check.

Only files included by `tsconfig.json` are scanned. Generated files with the
reserved `.schema.generated.ts` suffix must not be edited by hand. Generation
removes an obsolete generated file only if it has this generator's header and
is still covered by `tsconfig.json`. No arbitrary source files are deleted.

The generator uses the pinned `ts-json-schema-generator@2.4.0` as a development
dependency. It discovers markers using the library's TypeScript AST and uses
its schema generator on the exact marked declarations. The existing adapter
inlines non-recursive references, converts provably disjoint unions to `oneOf`,
and rejects unsupported schemas. Every output is checked against the native
Harness tool schema validator before the generator writes files. Recursive
schemas, overlapping `anyOf`, and other unsupported constructs fail explicitly.
