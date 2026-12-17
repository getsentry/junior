import { Hono } from "hono";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { type AppContext } from "@/app/context";
import { signedInViewer } from "./user";

export function stopRequest(
  appContext: AppContext,
  threadId: string,
  email: string,
) {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (context, next) => {
    context.set("viewer", await signedInViewer(appContext, email));
    await next();
  });
  app.route(
    "/",
    createJuniorApi({
      app: appContext,
    }),
  );
  return app.request(
    `http://localhost/api/threads/${encodeURIComponent(threadId)}/stop`,
    { method: "POST" },
  );
}
