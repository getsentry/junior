import { createHash } from "node:crypto";
import type { MiddlewareHandler } from "hono";
import { CONTENT_VERSION_HEADER } from "./schema/response";

export function contentVersion(body: unknown): string {
  const content = JSON.stringify(body, function (key, value: unknown) {
    return this === body && key === "generatedAt" ? undefined : value;
  });
  return createHash("sha256").update(content).digest("base64url");
}

export function contentVersionHeaders(version: string) {
  return {
    "cache-control": "private, no-store",
    [CONTENT_VERSION_HEADER]: version,
  };
}

export const revalidateContent: MiddlewareHandler = async (context, next) => {
  await next();
  const response = context.res;
  if (
    context.req.method !== "GET" ||
    response.status !== 200 ||
    response.headers.has(CONTENT_VERSION_HEADER) ||
    !response.headers.get("content-type")?.startsWith("application/json")
  ) {
    return;
  }
  const version = contentVersion(await response.clone().json());
  for (const [name, value] of Object.entries(contentVersionHeaders(version))) {
    context.header(name, value);
  }
  if (context.req.header(CONTENT_VERSION_HEADER) !== version) return;
  context.res = new Response(null, {
    headers: context.res.headers,
    status: 304,
  });
};

export const REVALIDATED_READ_PATHS = [
  "/api/threads/:threadId/agents",
  "/api/threads/:threadId/questions",
  "/api/threads/:threadId/todos",
  "/api/threads/:threadId/watches",
  "/api/inbox-items",
  "/api/inbox-items/:id",
  "/api/people/me/spend",
] as const;
