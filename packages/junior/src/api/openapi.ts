/**
 * Build the OpenAPI document of the REST API from the operations that set
 * `api`. A route that no operation serves is not in the document.
 */
import * as z from "zod";
import type { ApiOverrides, SignedInOperation } from "./operation";
import { apiErrorSchema } from "./schema/response";

function jsonSchema(schema: z.ZodType, io: "input" | "output") {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, {
    io,
    unrepresentable: "any",
  });
  return rest;
}

function jsonContent(schema: unknown) {
  return { "application/json": { schema } };
}

interface OpenApiOperation {
  operationId: string;
  description: string;
  tags: string[];
  parameters?: {
    name: string;
    in: string;
    required: boolean;
    schema: unknown;
  }[];
  requestBody?: { required: boolean; content: unknown };
  responses: Record<string, { description: string; content?: unknown }>;
}

function describeOperation(
  operation: SignedInOperation,
  { method, path, status }: ApiOverrides,
) {
  const input = jsonSchema(operation.input, "input");
  const properties = input.properties ?? {};
  const required = new Set(input.required ?? []);
  const pathNames = [...path.matchAll(/:(\w+)/g)].map((match) => match[1]!);
  const fields = Object.entries(properties).filter(
    ([name]) => !pathNames.includes(name),
  );
  const parameters = pathNames.map((name) => ({
    name,
    in: "path",
    required: true,
    schema: properties[name] ?? { type: "string" },
  }));
  const description: OpenApiOperation = {
    operationId: operation.name,
    description: operation.description,
    tags: [path.split("/")[2] ?? "api"],
    responses: {
      ...(status === 204
        ? { "204": { description: "Done." } }
        : {
            [status ?? 200]: {
              description: "The result.",
              content: jsonContent(jsonSchema(operation.output, "output")),
            },
          }),
      default: {
        description: "The request failed.",
        content: jsonContent({ $ref: "#/components/schemas/ApiError" }),
      },
    },
  };
  if (method === "GET") {
    for (const [name, schema] of fields) {
      parameters.push({
        name,
        in: "query",
        required: required.has(name),
        schema,
      });
    }
  } else if (fields.length > 0) {
    const bodyRequired = fields
      .map(([name]) => name)
      .filter((name) => required.has(name));
    description.requestBody = {
      required: bodyRequired.length > 0,
      content: jsonContent({
        ...input,
        properties: Object.fromEntries(fields),
        required: bodyRequired,
      }),
    };
  }
  if (parameters.length > 0) description.parameters = parameters;
  return description;
}

/** Build the OpenAPI 3.1 document of the operations that set `api`. */
export function buildOpenApiDocument(
  operations: readonly SignedInOperation[],
  info: { title: string; version: string },
) {
  const paths: Record<string, Record<string, OpenApiOperation>> = {};
  for (const operation of operations) {
    const { api } = operation;
    if (!api) continue;
    (paths[api.path.replace(/:(\w+)/g, "{$1}")] ??= {})[
      api.method.toLowerCase()
    ] = describeOperation(operation, api);
  }
  return {
    openapi: "3.1.0",
    info,
    paths,
    components: {
      schemas: { ApiError: jsonSchema(apiErrorSchema, "output") },
    },
  };
}
