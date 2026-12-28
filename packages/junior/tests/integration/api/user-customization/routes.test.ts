import type { AppContext } from "@/app/context";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { userCustomizationSchema } from "@/api/schema";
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

async function putCustomization(
  app: ReturnType<typeof authenticatedApi>,
  customization: string,
) {
  return await app.request("http://localhost/api/user-customization", {
    body: JSON.stringify({ customization }),
    headers: { "content-type": "application/json" },
    method: "PUT",
  });
}

describe("user customization API", () => {
  it("is hidden unless the app opts in", async () => {
    const response = await authenticatedApi(testApp()).request(
      "http://localhost/api/user-customization",
    );

    expect(response.status).toBe(404);
  });

  it("saves, reads, and clears only the viewer's own text", async () => {
    const configured = patchConfig(testApp(), {
      experimental: {
        ...SUITE_EXPERIMENTAL,
        "user-customization": true,
      },
    });
    const ownerApi = authenticatedApi(configured);
    const otherApi = authenticatedApi(configured, "other@example.com");

    const saved = await putCustomization(ownerApi, "  Keep replies short.  ");
    expect(saved.status).toBe(200);
    expect(userCustomizationSchema.parse(await saved.json())).toEqual({
      customization: "Keep replies short.",
    });

    const read = await ownerApi.request(
      "http://localhost/api/user-customization",
    );
    expect(userCustomizationSchema.parse(await read.json())).toEqual({
      customization: "Keep replies short.",
    });
    const otherRead = await otherApi.request(
      "http://localhost/api/user-customization",
    );
    expect(userCustomizationSchema.parse(await otherRead.json())).toEqual({
      customization: "",
    });

    expect((await putCustomization(ownerApi, "x".repeat(1_001))).status).toBe(
      400,
    );

    await putCustomization(ownerApi, "");
    const cleared = await ownerApi.request(
      "http://localhost/api/user-customization",
    );
    expect(userCustomizationSchema.parse(await cleared.json())).toEqual({
      customization: "",
    });
  });
});
