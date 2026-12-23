import type { MiddlewareHandler } from "hono";
import {
  contentVersion,
  contentVersionHeaders,
} from "@/operations/content-version";
import { CONTENT_VERSION_HEADER } from "@/operations/response-schema";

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
