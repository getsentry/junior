import type {
  PluginApiRouteRequestContext,
  PluginRouteApp,
  PluginWebMessage,
  PluginWebMessageResult,
} from "@sentry/junior-plugin-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { googlePlugin } from "../src/index";
import { stubGoogleEnv } from "./fixture";

const HOST = "https://junior.example.com";
const PERSON = "person@example.com";
const CONVERSATION_ID = "slack:C1:1700000000.000100";
const DRIVE = "https://www.googleapis.com/drive/v3/files";

function session(email = PERSON): PluginApiRouteRequestContext {
  return {
    auth: { user: { email, emailVerified: true, isAdmin: false } },
    pluginName: "google",
  };
}

/** Plugin routes with a `messages.send` that records what it gets. */
function pickRoutes(result: PluginWebMessageResult = { status: "accepted" }) {
  const sent: Array<PluginWebMessage & { data: string }> = [];
  const app: PluginRouteApp = googlePlugin().hooks!.apiRoutes!({
    db: {},
    messages: {
      async send(message: PluginWebMessage) {
        const [file] = message.files;
        sent.push({
          ...message,
          data: await new Response(file!.body).text(),
        });
        return result;
      },
    },
  } as never)!;
  return { app, sent };
}

async function startPick(app: PluginRouteApp) {
  const response = await app.fetch(
    new Request(
      `${HOST}/pick/start?conversation_id=${encodeURIComponent(CONVERSATION_ID)}`,
    ),
    session(),
  );
  expect(response.status).toBe(302);
  return {
    cookie: response.headers.get("set-cookie")!.split(";")[0]!,
    location: new URL(response.headers.get("location")!),
  };
}

function callback(app: PluginRouteApp, cookie: string, state: string) {
  return app.fetch(
    new Request(
      `${HOST}/oauth/callback?state=${state}&code=auth-code&picked_file_ids=file-1`,
      { headers: { cookie } },
    ),
    session(),
  );
}

/** Google token and Drive endpoints for one picked file. */
function stubGoogle(file: { content: string; mimeType: string; name: string }) {
  const fetch = vi.fn(
    async (url: string | URL | Request, init?: RequestInit) => {
      const href = String(url instanceof Request ? url.url : url);
      if (href === "https://oauth2.googleapis.com/token") {
        return Response.json({
          access_token: "picker-token",
          expires_in: 3599,
          scope: "https://www.googleapis.com/auth/drive.file",
        });
      }
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer picker-token",
      );
      const parsed = new URL(href);
      if (parsed.pathname === "/drive/v3/files/file-1") {
        return parsed.searchParams.get("alt") === "media"
          ? new Response(file.content)
          : Response.json({
              mimeType: file.mimeType,
              name: file.name,
              size: String(Buffer.byteLength(file.content)),
            });
      }
      if (parsed.pathname === "/drive/v3/files/file-1/export") {
        return new Response(file.content);
      }
      throw new Error(`unexpected fetch ${href}`);
    },
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("Google Drive pick", () => {
  beforeEach(() => {
    stubGoogleEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("asks Google only for drive.file, with the Picker and no refresh token", async () => {
    const { app } = pickRoutes();
    const { location } = await startPick(app);

    expect(location.origin + location.pathname).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(location.searchParams.get("scope")).toBe(
      "https://www.googleapis.com/auth/drive.file",
    );
    expect(location.searchParams.get("trigger_onepick")).toBe("true");
    expect(location.searchParams.get("login_hint")).toBe(PERSON);
    expect(location.searchParams.get("access_type")).toBeNull();
    expect(location.searchParams.get("redirect_uri")).toBe(
      `${HOST}/api/plugins/google/oauth/callback`,
    );
  });

  it("sends the picked file to the conversation as the person's message", async () => {
    const { app, sent } = pickRoutes();
    const { cookie, location } = await startPick(app);
    stubGoogle({
      content: "video-bytes",
      mimeType: "video/mp4",
      name: "Standup.mp4",
    });

    const response = await callback(
      app,
      cookie,
      location.searchParams.get("state")!,
    );

    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("picker-token");
    expect(sent).toEqual([
      expect.objectContaining({
        conversationId: CONVERSATION_ID,
        data: "video-bytes",
        files: [
          expect.objectContaining({
            bytes: 11,
            contentType: "video/mp4",
            filename: "Standup.mp4",
          }),
        ],
        userEmail: PERSON,
      }),
    ]);
  });

  it("exports a Doc as Markdown", async () => {
    const { app, sent } = pickRoutes();
    const { cookie, location } = await startPick(app);
    const fetch = stubGoogle({
      content: "# Notes",
      mimeType: "application/vnd.google-apps.document",
      name: "Notes",
    });

    await callback(app, cookie, location.searchParams.get("state")!);

    expect(String(fetch.mock.calls.at(-1)![0])).toBe(
      `${DRIVE}/file-1/export?mimeType=text%2Fmarkdown`,
    );
    expect(sent[0]).toMatchObject({
      data: "# Notes",
      files: [{ contentType: "text/markdown", filename: "Notes.md" }],
    });
  });

  it("shows why core refused the message", async () => {
    const { app } = pickRoutes({
      error: "Only participants can add messages. Join the conversation first.",
      status: "rejected",
    });
    const { cookie, location } = await startPick(app);
    stubGoogle({ content: "x", mimeType: "image/png", name: "a.png" });

    const response = await callback(
      app,
      cookie,
      location.searchParams.get("state")!,
    );

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Join the conversation first.");
  });

  it("refuses a callback that did not start in this browser", async () => {
    const { app, sent } = pickRoutes();
    const { cookie } = await startPick(app);
    const fetch = stubGoogle({
      content: "x",
      mimeType: "image/png",
      name: "a.png",
    });

    const response = await callback(app, cookie, "forged-state");

    // A state that no pick started goes to the admin sign-in callback.
    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });
});
