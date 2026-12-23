import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import * as z from "zod";
import { startSpan } from "@/chat/sentry";
import { apiErrorSchema } from "./response-schema";

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

function noStoreInit(init?: ResponseInit): ResponseInit {
  if (!init) return { headers: NO_STORE_HEADERS };
  const headers = new Headers(init.headers);
  if (!headers.has("cache-control")) {
    headers.set("cache-control", "no-store");
  }
  return { ...init, headers };
}

export interface SerializedResponse {
  attributes?: Record<string, number>;
  body: string;
}

export function jsonResponse<TSchema extends z.ZodType>(
  schema: TSchema,
  value: z.input<TSchema>,
  init?: ResponseInit,
  serialize: (parsed: z.output<TSchema>) => SerializedResponse = (parsed) => ({
    body: JSON.stringify(parsed),
  }),
): Response {
  return startSpan({ name: "Write API response", op: "serialize" }, (span) => {
    const startedAt = performance.now();
    const parsed = schema.parse(value);
    const parsedAt = performance.now();
    const { attributes, body } = serialize(parsed);
    span.setAttributes({
      ...attributes,
      "app.api.response.chars": body.length,
      "app.api.response.json_stringify_ms": Math.round(
        performance.now() - parsedAt,
      ),
      "app.api.response.schema_parse_ms": Math.round(parsedAt - startedAt),
    });
    const responseInit = noStoreInit(init);
    const headers = new Headers(responseInit.headers);
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    return new Response(body, { ...responseInit, headers });
  });
}

export function emptyResponse(status: 204 | 200 = 204): Response {
  return new Response(null, noStoreInit({ status }));
}

export function invalidRequestMessage(
  message: string,
  error: Pick<z.ZodError, "issues">,
): string {
  const issue = error.issues[0];
  if (!issue) return message;
  const path = issue.path.map(String).join(".");
  const problem = /[.!?]$/.test(issue.message)
    ? issue.message
    : `${issue.message}.`;
  return `${message} ${path ? `${path}: ` : ""}${problem}`;
}

export function throwApiError(
  status: ContentfulStatusCode,
  message: string,
  cause?: unknown,
): never {
  throw new HTTPException(status, {
    ...(cause === undefined ? undefined : { cause }),
    message,
    res: jsonResponse(apiErrorSchema, { error: message }, { status }),
  });
}
