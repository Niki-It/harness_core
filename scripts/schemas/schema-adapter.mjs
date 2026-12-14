// Only lossless conversions to the Harness JSON Schema subset are allowed.
const kinds = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
const annotations = new Set(["title", "description", "default", "examples"]);
const metadata = new Set(["$schema", "definitions", "$defs"]);

function fail(message)
{
    throw new Error(`Unsupported generated schema: ${message}`);
}

function record(value)
{
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function scalarType(value)
{
    if (value === null) return "null";
    if (["string", "number", "boolean"].includes(typeof value)) return typeof value;
    fail("non-scalar literal");
}

function literals(node)
{
    if (Object.hasOwn(node, "const")) return [node.const];
    if (Array.isArray(node.enum)) return node.enum;

    return undefined;
}

function disjoint(a, b)
{
    if (a.oneOf) return a.oneOf.every(branch => disjoint(branch, b));
    if (b.oneOf) return b.oneOf.every(branch => disjoint(a, branch));

    if (a.type !== b.type)
    {
        const numeric = ["number", "integer"];
        return !(numeric.includes(a.type) && numeric.includes(b.type));
    }

    const left = literals(a);
    const right = literals(b);

    if (left && right) return left.every(value => !right.includes(value));
    if (a.type !== "object") return false;

    // Required fields with mutually exclusive values prove a tagged union.
    return (a.required ?? []).some(key =>
        (b.required ?? []).includes(key)
        && disjoint(a.properties[key], b.properties[key])
    );
}

function union(branches, path)
{
    if (!Array.isArray(branches) || branches.length === 0) fail(`${path}: empty union`);
    if (branches.length === 1) return branches[0];

    for (let i = 0; i < branches.length; i++)
    {
        for (let j = i + 1; j < branches.length; j++)
        {
            if (!disjoint(branches[i], branches[j]))
                fail(`${path}: anyOf branches ${i} and ${j} may overlap`);
        }
    }

    return { oneOf: branches };
}

export function adaptSchema(root)
{
    function resolve(ref)
    {
        if (typeof ref !== "string" || !ref.startsWith("#/"))
            fail(`external or invalid reference ${ref}`);

        let target = root;

        for (const token of decodeURIComponent(ref.slice(2)).split("/"))
        {
            const key = token.replace(/~1/g, "/").replace(/~0/g, "~");
            if (!record(target) || !Object.hasOwn(target, key)) fail(`missing ${ref}`);
            target = target[key];
        }

        return target;
    }

    function visit(raw, path, refs = [])
    {
        if (!record(raw)) fail(`${path}: expected a schema object`);

        if (raw !== root && Object.keys(raw).some(key => metadata.has(key)))
            fail(`${path}: nested schema document`);

        const node = Object.fromEntries(Object.entries(raw).filter(([key]) =>
            raw !== root || !metadata.has(key)
        ));
        const notes = Object.fromEntries(Object.entries(node).filter(([key]) =>
            annotations.has(key)
        ));

        for (const key of Object.keys(notes)) delete node[key];

        if (Object.hasOwn(node, "$ref"))
        {
            const ref = node.$ref;
            if (Object.keys(node).length !== 1) fail(`${path}: reference with constraints`);
            if (refs.includes(ref)) fail(`${path}: recursive reference ${ref}`);
            return { ...visit(resolve(ref), path, [...refs, ref]), ...notes };
        }

        if (Object.hasOwn(node, "anyOf") || Object.hasOwn(node, "oneOf"))
        {
            if (Object.keys(node).length !== 1) fail(`${path}: union with constraints`);
            const source = node.anyOf ?? node.oneOf;
            if (!Array.isArray(source) || source.length === 0) fail(`${path}: empty union`);
            const branches = source.map((branch, i) => visit(branch, `${path}[${i}]`, refs));
            const result = node.anyOf ? union(branches, path) : { oneOf: branches };
            return { ...result, ...notes };
        }

        const values = literals(node);

        // The native validator accepts only single-type scalar enums.
        if (Array.isArray(node.type) || (!node.type && values))
        {
            const allowed = Object.keys(node).every(key =>
                ["type", "enum", "const"].includes(key)
            );
            if (!allowed) fail(`${path}: multi-type schema with extra constraints`);
            const types = node.type ?? [...new Set(values.map(scalarType))];
            if (!Array.isArray(types) || types.length === 0 ||
                types.some(type => !kinds.has(type)))
                fail(`${path}: invalid types`);
            if (values && types.includes("integer"))
                fail(`${path}: integer literals in multi-type schemas`);
            const branches = types.flatMap(type =>
            {
                if (!values) return [{ type }];
                const selected = values.filter(value => scalarType(value) === type);
                return selected.length ? [{ type, enum: selected }] : [];
            });
            return {
                ...union(branches.map(branch => visit(branch, path, refs)), path),
                ...notes
            };
        }

        if (!kinds.has(node.type)) fail(`${path}: unsupported or unconstrained type`);

        const allowed = {
            object: ["properties", "required", "additionalProperties"],
            array: ["items"],
            string: ["enum", "const"],
            number: ["enum", "const"],
            integer: ["enum", "const"],
            boolean: ["enum", "const"],
            null: ["enum", "const"]
        }[node.type];

        for (const key of Object.keys(node))
        {
            if (key !== "type" && !allowed.includes(key)) fail(`${path}: ${key}`);
        }

        if (node.type === "object")
        {
            if (node.properties !== undefined && !record(node.properties))
                fail(`${path}: invalid properties`);
            if (node.required !== undefined && (!Array.isArray(node.required) ||
                node.required.some(key => typeof key !== "string" ||
                    !Object.hasOwn(node.properties ?? {}, key))))
                fail(`${path}: invalid required fields`);
            if (node.additionalProperties !== undefined &&
                typeof node.additionalProperties !== "boolean")
                fail(`${path}: typed index signature`);
            if (node.properties)
            {
                node.properties = Object.fromEntries(Object.entries(node.properties).map(
                    ([key, value]) => [key, visit(value, `${path}.${key}`, refs)]
                ));
            }
        }
        else if (node.type === "array")
        {
            if (!record(node.items)) fail(`${path}: expected homogeneous array items`);
            node.items = visit(node.items, `${path}[]`, refs);
        }

        return { ...node, ...notes };
    }

    return visit(root, "$");
}
