type JsonSchema = Record<string, unknown>;

function asSchema(value: unknown): JsonSchema {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonSchema)
    : {};
}

function propertyList(schema: JsonSchema): string {
  const properties = asSchema(schema["properties"]);
  const required = new Set(
    Array.isArray(schema["required"]) ? schema["required"] : [],
  );
  return Object.entries(properties)
    .map(([name, value]) => {
      const property = asSchema(value);
      const optional = !required.has(name) || "default" in property;
      return `${name}${optional ? "?" : ""}: ${schemaType(property)}`;
    })
    .join(", ");
}

function schemaType(schema: JsonSchema): string {
  if ("const" in schema) {
    return JSON.stringify(schema["const"]);
  }
  if (Array.isArray(schema["enum"])) {
    return schema["enum"].map((value) => JSON.stringify(value)).join(" | ");
  }
  const variants = schema["anyOf"] ?? schema["oneOf"];
  if (Array.isArray(variants)) {
    return variants.map((variant) => schemaType(asSchema(variant))).join(" | ");
  }
  const types = Array.isArray(schema["type"])
    ? schema["type"]
    : [schema["type"] ?? (schema["properties"] ? "object" : undefined)];
  return types
    .map((type) => {
      if (type === "array") {
        const item = schemaType(asSchema(schema["items"]));
        return item.includes(" | ") ? `(${item})[]` : `${item}[]`;
      }
      if (type === "object") {
        const properties = propertyList(schema);
        return properties ? `{ ${properties} }` : "object";
      }
      return typeof type === "string" ? type : "unknown";
    })
    .join(" | ");
}

export function summarizeInputSchema(schema: Record<string, unknown>): string {
  if (!schema["properties"] && (schema["anyOf"] ?? schema["oneOf"])) {
    return schemaType(schema);
  }
  return propertyList(schema) || "No arguments.";
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function allowedValues(value: unknown): string[] {
  const schema = asSchema(value);
  return [
    schema["const"],
    ...asList(schema["enum"]),
    ...(schema["items"] ? allowedValues(schema["items"]) : []),
    ...asList(schema["anyOf"] ?? schema["oneOf"]).flatMap(allowedValues),
  ].filter((allowed) => typeof allowed === "string");
}

export function parametersWithFixedValues(schema: JsonSchema): string {
  return Object.entries(asSchema(schema["properties"]))
    .map(([name, property]) => ({ name, values: allowedValues(property) }))
    .filter(({ values }) => values.length > 0)
    .map(({ name, values }) => `${name} (${values.join(", ")})`)
    .join(", ");
}
