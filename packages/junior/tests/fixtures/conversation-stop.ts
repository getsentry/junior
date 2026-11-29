import { Hono } from "hono";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { getAppContext } from "@/app/context";
import type { ConversationFixture } from "./conversation";
import { signedInViewer } from "./user";

/** Sends the dashboard's stop request for a Conversation as `email`. */
export function stopRequest(
  fixture: ConversationFixture,
  conversationId: string,
  email: string,
) {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (context, next) => {
    context.set("viewer", await signedInViewer(email));
    await next();
  });
  app.route(
    "/",
    createJuniorApi({
      app: getAppContext(),
      conversationWorkQueue: fixture.queue,
    }),
  );
  return app.request(
    `http://localhost/api/conversations/${encodeURIComponent(conversationId)}/stop`,
    { method: "POST" },
  );
}
