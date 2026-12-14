import type { JsonSchemaNode, ObjectJsonSchema } from "@deepseek-ai/dsh-tools";
import { assertObjectJsonSchema } from "@deepseek-ai/dsh-tools";

declare const outputType: unique symbol;

// The generator couples a concrete TypeScript type to its wire schema.
export interface GeneratedOutput<O>
{
    readonly kind: "generated";
    readonly schema: JsonSchemaNode;
    readonly [outputType]?: O;
}

export function wrapOutput(value: JsonSchemaNode): ObjectJsonSchema
{
    const schema: ObjectJsonSchema = {
        type: "object",
        properties: { value },
        required: ["value"],
        additionalProperties: false
    };

    assertObjectJsonSchema(schema);

    return schema;
}
