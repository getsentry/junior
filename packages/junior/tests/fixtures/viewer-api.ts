import { Hono } from "hono";
import { createJuniorApi, type JuniorApiOptions } from "@/api";
import type { AppContext } from "@/app/context";
import type { JuniorApiEnv } from "@/operations/route-env";
import { signedInViewer } from "./user";

export async function signedInJuniorApi(
  app: AppContext,
  email: string,
  options: Omit<JuniorApiOptions, "app"> = {},
): Promise<Hono<JuniorApiEnv>> {
  const viewer = await signedInViewer(app, email);
  const api = new Hono<JuniorApiEnv>();
  api.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  api.route("/", createJuniorApi({ ...options, app }));
  return api;
}
