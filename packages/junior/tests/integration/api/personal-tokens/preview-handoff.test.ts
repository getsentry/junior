import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLocalSource, type Identity } from "@sentry/junior-plugin-api";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { apiErrorSchema, createdPersonalTokenSchema } from "@/api/schema";
import { turnBehavior } from "@/threads/kind-behavior";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { createTools } from "@/app/tool-support/create-tools";
import { createToolState } from "@/chat/tool-runtime/tool-state";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import { renewPreviewOrigins } from "@/personal-tokens/preview-origins";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

const THREAD_ID = "local:preview-handoff:current";
const PREVIEW_URL = "https://sb-handoff.vercel.run";
const IDENTITY: Identity = {
  id: "identity-1",
  provider: "slack",
  providerSubjectId: "U123",
};

async function unused(): Promise<never> {
  throw new Error("The Preview test does not use the Sandbox.");
}

async function viewer(email: string) {
  const user = await resolveViewerUser(testApp(), email);
  if (!user) throw new Error(`missing viewer for ${email}`);
  return user;
}

async function createPreviewAs(
  email: string,
  url = PREVIEW_URL,
  resolveActorIdentity: ToolRuntimeContext["resolveActorIdentity"] = async () => ({
    identity: IDENTITY,
    user: await viewer(email),
  }),
) {
  const tools = createTools(
    [],
    {},
    {
      app: testApp(),
      threadId: THREAD_ID,
      destination: { platform: "local", threadId: THREAD_ID },
      egress: {
        async fetch() {
          return new Response("ok");
        },
      },
      resolveActorIdentity,
      source: createLocalSource(THREAD_ID),
      turnTools: turnBehavior({
        kind: "thread",
        hasParent: false,
        personInput: true,
      }).tools,
      workspace: {
        createPreview: async () => url,
        readFileToBuffer: unused,
        runCommand: unused,
        writeFiles: unused,
        writeFileStream: unused,
      },
    },
    { toolState: createToolState() },
  );
  const tool = tools["createPreview"];
  if (!tool?.execute || !tool.prepareArguments) {
    throw new Error("createPreview is missing");
  }
  return await tool.execute(tool.prepareArguments({ port: 3000 }), {});
}

function createToken(email: string, previewOrigin: string) {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (c, next) => {
    c.set("viewer", await viewer(email));
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return app.request("http://localhost/api/personal-tokens", {
    body: JSON.stringify({ name: "Live preview", previewOrigin }),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

describe("personal token handoff to a Preview", () => {
  afterEach(async () => {
    vi.useRealTimers();
  });

  it("creates a token only for the person who asked for the Preview", async () => {
    await createPreviewAs("owner@example.com");

    const owner = await createToken("Owner@example.com", PREVIEW_URL);
    const other = await createToken("other@example.com", PREVIEW_URL);

    expect(owner.status).toBe(200);
    expect(createdPersonalTokenSchema.parse(await owner.json()).token).toMatch(
      /^jr_pat_/,
    );
    expect(other.status).toBe(403);
    expect(apiErrorSchema.parse(await other.json())).toEqual({
      error: "This Preview was not made for you.",
    });
  });

  it("lets each person who asked for the Preview send it a token", async () => {
    await createPreviewAs("owner@example.com");
    await createPreviewAs("other@example.com");

    const owner = await createToken("owner@example.com", PREVIEW_URL);
    const other = await createToken("other@example.com", PREVIEW_URL);

    expect(owner.status).toBe(200);
    expect(other.status).toBe(200);
  });

  it("renews the Preview when its Sandbox resumes with the same URL", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await createPreviewAs("owner@example.com");
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1_000);
    const expired = await createToken("owner@example.com", PREVIEW_URL);

    await renewPreviewOrigins(
      testApp(),
      { previewUrls: () => [PREVIEW_URL] },
      async () => await viewer("owner@example.com"),
    );
    const renewed = await createToken("owner@example.com", PREVIEW_URL);

    expect(expired.status).toBe(403);
    expect(renewed.status).toBe(200);
  });

  it("returns the Preview when Junior cannot record it", async () => {
    const result = await createPreviewAs(
      "owner@example.com",
      "https://sb-unrecorded.vercel.run",
      async () => {
        throw new Error("identity lookup failed");
      },
    );
    const response = await createToken(
      "owner@example.com",
      "https://sb-unrecorded.vercel.run",
    );

    expect(JSON.stringify(result)).toContain(
      "https://sb-unrecorded.vercel.run",
    );
    expect(response.status).toBe(403);
  });

  it("rejects a Preview that Junior did not make", async () => {
    const response = await createToken(
      "owner@example.com",
      "https://sb-unknown.vercel.run",
    );

    expect(response.status).toBe(403);
  });

  it("rejects a preview URL that is not an origin", async () => {
    const response = await createToken(
      "owner@example.com",
      `${PREVIEW_URL}/steal`,
    );

    expect(response.status).toBe(400);
  });
});
