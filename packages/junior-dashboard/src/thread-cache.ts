import { createHash } from "node:crypto";
import { THREAD_DETAIL_VERSION_HEADER } from "@sentry/junior/api/schema";
import type { MiddlewareHandler } from "hono";

export const revalidateThread: MiddlewareHandler = async (context, next) => {
  await next();
  if (context.req.method !== "GET" || context.res.status !== 200) return;

  const report = (await context.res.clone().json()) as Record<string, unknown>;
  if (typeof report["threadId"] !== "string") return;
  const { generatedAt: _generatedAt, mailbox, ...content } = report;
  const version = createHash("sha256")
    .update(JSON.stringify(content))
    .digest("hex");
  context.header("cache-control", "private, no-store");
  context.header(THREAD_DETAIL_VERSION_HEADER, version);
  if (context.req.header(THREAD_DETAIL_VERSION_HEADER) !== version) return;
  context.res = mailbox
    ? new Response(JSON.stringify({ mailbox, unchanged: true }), {
        headers: context.res.headers,
      })
    : new Response(null, { status: 304, headers: context.res.headers });
};
