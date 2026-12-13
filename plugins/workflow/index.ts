export const name = "workflow";

export * from "./block.ts";
export * from "./runtime.ts";
export * from "./composition.ts";
export * from "./standard.ts";

export function apply(): void
{
    // Scenario plugins create their own contexts and graphs.
}
