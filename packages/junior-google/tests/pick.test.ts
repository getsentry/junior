import type {
  PluginApiRouteRequestContext,
  PluginRouteApp,
  PluginWebMessage,
  PluginWebMessageCheck,
  PluginWebMessageResult,
} from "@sentry/junior-plugin-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { googlePlugin } from "../src/index";
import { stubGoogleEnv } from "./fixture";

const HOST = "https://junior.example.com";
const PERSON = "person@example.com";
const THREAD_ID = "slack:C1:1700000000.000100";
const DRIVE = "https://www.googleapis.com/drive/v3/files";

function session(email = PERSON): PluginApiRouteRequestContext {
  return {
    auth: { user: { email, emailVerified: true, isAdmin: false } },
    pluginName: "google",
  };
}

/** Plugin routes with `messages` that record what they get. */
function pickRoutes(
  result: PluginWebMessageResult = { status: "accepted" },
  target: PluginWebMessageCheck = {
    status: "ok",
    title: "Standup notes",
    visibility: "private",
  },
) {
  const sent: Array<PluginWebMessage & { data: string }> = [];
  const log = { error: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const app: PluginRouteApp = googlePlugin().hooks!.apiRoutes!({
    db: {},
    log,
    messages: {
      async check() {
        return target;
      },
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
  return { app, log, sent };
}

function confirmPage(app: PluginRouteApp) {
  return app.fetch(
    new Request(
      `${HOST}/pick/start?thread_id=${encodeURIComponent(THREAD_ID)}`,
    ),
    session(),
  );
}

function postStart(app: PluginRouteApp, origin = HOST) {
  return app.fetch(
    new Request(`${HOST}/pick/start`, {
      body: new URLSearchParams({ thread_id: THREAD_ID }),
      headers: { origin },
      method: "POST",
    }),
    session(),
  );
}

async function startPick(app: PluginRouteApp) {
  const response = await postStart(app);
  expect(response.status).toBe(303);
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

  it("names the thread and who can open the file before the pick", async () => {
    const { app } = pickRoutes();

    const response = await confirmPage(app);

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("“Standup notes”");
    expect(html).toContain("Only participants of this private thread");
    expect(html).toContain('<form method="post">');
  });

  it("refuses before Google when the person cannot add messages", async () => {
    const { app } = pickRoutes(undefined, {
      error: "Only participants can add messages. Join the conversation first.",
      status: "rejected",
    });

    const response = await confirmPage(app);

    expect(response.status).toBe(403);
    expect(await response.text()).toContain("Join the conversation first.");
  });

  it("starts a pick only from a post on the Junior site", async () => {
    const { app } = pickRoutes();

    const response = await postStart(app, "https://attacker.example.com");

    expect(response.status).toBe(403);
    expect(response.headers.get("location")).toBeNull();
  });

  it("sends the picked file to the thread as the person's message", async () => {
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
        context: session(),
        data: "video-bytes",
        files: [
          expect.objectContaining({
            bytes: 11,
            contentType: "video/mp4",
            filename: "Standup.mp4",
          }),
        ],
        threadId: THREAD_ID,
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

    // A pick callback with no matching cookie shows an expired pick, not the
    // admin setup page.
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("already finished or expired");
    expect(fetch).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
  });

  it("explains a file whose owner turned off downloads", async () => {
    const { app, sent } = pickRoutes();
    const { cookie, location } = await startPick(app);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string | URL | Request) => {
        const href = String(url instanceof Request ? url.url : url);
        if (href === "https://oauth2.googleapis.com/token") {
          return Response.json({
            access_token: "picker-token",
            expires_in: 3599,
          });
        }
        return Response.json({
          capabilities: { canDownload: false },
          mimeType: "video/mp4",
          name: "Board.mp4",
          size: "10",
        });
      }),
    );

    const response = await callback(
      app,
      cookie,
      location.searchParams.get("state")!,
    );

    expect(await response.text()).toContain("turned off downloads");
    expect(sent).toEqual([]);
  });

  it("shows a page and reports an unexpected failure", async () => {
    const { app, log } = pickRoutes();
    const { cookie, location } = await startPick(app);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("socket reset");
      }),
    );

    const response = await callback(
      app,
      cookie,
      location.searchParams.get("state")!,
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(log.error).toHaveBeenCalledWith(
      "Google Drive pick failed",
      {},
      expect.any(TypeError),
    );
  });
});
