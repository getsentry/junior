import { type AppContext } from "@/app/context";
import { Hono } from "hono";
import { expect } from "vitest";
import { createJuniorApi } from "@/api";
import type { JuniorApiEnv } from "@/api/route";
import {
  acceptedThreadMessageSchema,
  threadFeedSchema,
  spaceSchema,
} from "@/api/schema";
import { createThreadWorkQueueTestAdapter } from "./thread-work";
import { signedInViewer } from "./user";

export const queue = createThreadWorkQueueTestAdapter();

export function apiFor(
  appContext: AppContext,
  email?: string,
): Hono<JuniorApiEnv> {
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    if (email) context.set("viewer", await signedInViewer(appContext, email));
    await next();
  });
  app.route(
    "/",
    createJuniorApi({ app: appContext, conversationWorkQueue: queue }),
  );
  return app;
}

export async function request(
  app: Hono<JuniorApiEnv>,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return await app.request(`http://localhost/api${path}`, {
    method,
    ...(body === undefined
      ? undefined
      : {
          body: JSON.stringify(body),
          headers: { "content-type": "application/json" },
        }),
  });
}

export async function send(
  app: Hono<JuniorApiEnv>,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return await request(app, method, `/spaces${path}`, body);
}

export async function createSpace(app: Hono<JuniorApiEnv>, name: string) {
  return spaceSchema.parse(
    await (await send(app, "POST", "", { name })).json(),
  );
}

export async function startRootThread(
  app: Hono<JuniorApiEnv>,
  key: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const response = await request(app, "POST", "/threads", {
    idempotencyKey: key,
    message: `Work for ${key}`,
    title: key,
    ...extra,
  });
  expect(response.status).toBe(200);
  return acceptedThreadMessageSchema.parse(await response.json()).threadId;
}

export async function spaceFeed(
  app: Hono<JuniorApiEnv>,
  spaceId: string,
  status = "active",
) {
  const response = await request(
    app,
    "GET",
    `/threads?${spaceId ? `spaceId=${spaceId}&` : ""}status=${status}`,
  );
  expect(response.status).toBe(200);
  return threadFeedSchema.parse(await response.json()).threads;
}

export async function startThread(
  app: AppContext,
  parentThreadId: string,
  id: string,
) {
  await app.stores.conversations.createChild({
    childConversationId: id,
    kind: "thread",
    parentConversationId: parentThreadId,
  });
  return id;
}
