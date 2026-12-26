import type { AppContext } from "@/app/context";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { contextDistillationSchema } from "@/api/schema";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { SUITE_EXPERIMENTAL } from "../../../fixtures/suite-experimental";
import { patchConfig } from "../../../fixtures/config";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

function authenticatedApi(app: AppContext, email = "person@example.com") {
  const api = new Hono<{ Variables: JuniorApiVariables }>();
  api.use("*", async (c, next) => {
    const viewer = await resolveViewerUser(app, email);
    if (!viewer) {
      throw new Error(`missing viewer for ${email}`);
    }
    c.set("viewer", viewer);
    await next();
  });
  api.route("/", createJuniorApi({ app }));
  return api;
}

async function readChoice(api: ReturnType<typeof authenticatedApi>) {
  const response = await api.request(
    "http://localhost/api/context-distillation",
  );
  return contextDistillationSchema.parse(await response.json());
}

describe("context distillation API", () => {
  it("is hidden unless the app opts in", async () => {
    const response = await authenticatedApi(testApp()).request(
      "http://localhost/api/context-distillation",
    );

    expect(response.status).toBe(404);
  });

  it("is off by default and changes only the viewer's own choice", async () => {
    const configured = patchConfig(testApp(), {
      experimental: {
        ...SUITE_EXPERIMENTAL,
        "context-distillation": true,
      },
    });
    const ownerApi = authenticatedApi(configured);
    const otherApi = authenticatedApi(configured, "other@example.com");

    expect(await readChoice(ownerApi)).toEqual({ enabled: false });

    const saved = await ownerApi.request(
      "http://localhost/api/context-distillation",
      {
        body: JSON.stringify({ enabled: true }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      },
    );
    expect(saved.status).toBe(200);

    expect(await readChoice(ownerApi)).toEqual({ enabled: true });
    expect(await readChoice(otherApi)).toEqual({ enabled: false });
  });
});
