import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { serveOperation } from "@/api/serve-operation";
import {
  defineOperation,
  type OperationServices,
  writeAnnotations,
} from "@/operations/operation";
import type { JuniorApiEnv } from "@/operations/route-env";

function jsonBodyRouter() {
  const runs: string[] = [];
  const router = new Hono<JuniorApiEnv>();
  router.use(async (context, next) => {
    context.set("viewer", {
      email: "person@example.com",
      id: "user-1",
      identities: [],
    });
    await next();
  });
  serveOperation(
    router,
    defineOperation({
      name: "echo",
      description: "Echo the text.",
      input: z.object({ text: z.string() }),
      output: z.object({ text: z.string() }),
      annotations: writeAnnotations,
      run: async (_viewer, input) => {
        runs.push(input.text);
        return input;
      },
      api: { method: "POST", path: "/api/echo", jsonBody: true },
    }),
    {} as OperationServices,
  );
  return { router, runs };
}

function post(router: Hono<JuniorApiEnv>, contentType: string) {
  return router.request("/api/echo", {
    method: "POST",
    headers: { "content-type": contentType },
    body: JSON.stringify({ text: "hi" }),
  });
}

describe("serveOperation jsonBody", () => {
  it("refuses a body that is not sent as JSON without running the operation", async () => {
    const { router, runs } = jsonBodyRouter();

    const response = await post(router, "text/plain");

    expect(response.status).toBe(415);
    await expect(response.json()).resolves.toEqual({
      error: "Send the request body as application/json.",
    });
    expect(runs).toEqual([]);
  });

  it("runs the operation for a JSON body", async () => {
    const { router, runs } = jsonBodyRouter();

    const response = await post(router, "Application/JSON; charset=utf-8");

    expect(response.status).toBe(200);
    expect(runs).toEqual(["hi"]);
  });
});
