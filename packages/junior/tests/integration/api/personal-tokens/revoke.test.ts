import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { resolveViewerUser } from "@/chat/identities/viewer";
import {
  createdPersonalTokenSchema,
  personalTokenListSchema,
  revokePersonalTokenResponseSchema,
} from "@/api/schema";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

function authenticatedApi(email = "person@example.com") {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (c, next) => {
    const viewer = await resolveViewerUser(testApp(), email);
    if (!viewer) {
      throw new Error(`missing viewer for ${email}`);
    }
    c.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return app;
}

async function createToken(app: ReturnType<typeof authenticatedApi>) {
  const response = await app.request("http://localhost/api/personal-tokens", {
    body: JSON.stringify({ name: "Revoke me" }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  return createdPersonalTokenSchema.parse(await response.json());
}

describe("personal token revoke API", () => {
  it("revokes an owned token and removes it from the active list", async () => {
    const app = authenticatedApi();
    const token = await createToken(app);

    const response = await app.request(
      `http://localhost/api/personal-tokens/${token.id}`,
      { method: "DELETE" },
    );

    expect(response.status).toBe(200);
    expect(
      revokePersonalTokenResponseSchema.parse(await response.json()),
    ).toEqual({ revoked: true });
    const listResponse = await app.request(
      "http://localhost/api/personal-tokens",
    );
    expect(personalTokenListSchema.parse(await listResponse.json())).toEqual({
      tokens: [],
    });
  });

  it("does not revoke a token owned by another viewer", async () => {
    const token = await createToken(authenticatedApi());
    const response = await authenticatedApi("other@example.com").request(
      `http://localhost/api/personal-tokens/${token.id}`,
      { method: "DELETE" },
    );

    expect(response.status).toBe(404);
  });
});
