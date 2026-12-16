import type {
  PluginApiRouteRequestContext,
  PluginLogger,
  PluginRouteApp,
  PluginWebMessages,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GoogleConfig } from "./config";
import {
  DRIVE_FILE_SCOPE,
  exchangeGooglePickCode,
  googlePickAuthorizationUrl,
  GooglePickError,
  openPickedFile,
} from "./drive/picked-file";
import { createGoogleSignInRequest } from "./oauth";
import {
  escapeHtml,
  GOOGLE_PLUGIN_ROUTE_PREFIX,
  googleRouteUrl,
  htmlPage,
  readCookie,
} from "./route-html";

const PICK_COOKIE_PREFIX = "junior_google_pick_";

const PICK_MAX_AGE_SECONDS = 30 * 60;

const CALLBACK_PATH = "/oauth/callback";
const PICK_COOKIE_PATH = `${GOOGLE_PLUGIN_ROUTE_PREFIX}${CALLBACK_PATH}`;
const STATE_PATTERN = /^[\w-]{1,64}$/;

const pickCookieSchema = z.object({
  codeVerifier: z.string().min(1),
  threadId: z.string().min(1),
});

type PickCookie = z.infer<typeof pickCookieSchema>;

function threadPath(threadId: string): string {
  return `/conversations/${encodeURIComponent(threadId)}`;
}

function viewerEmail(
  context: PluginApiRouteRequestContext | undefined,
): string | undefined {
  const user = context?.auth.user;
  const email = user?.email?.trim().toLowerCase();
  return email && user?.emailVerified === true ? email : undefined;
}

function pickCookie(state: string, value: string, maxAgeSeconds: number) {
  return `${PICK_COOKIE_PREFIX}${state}=${value}; Path=${PICK_COOKIE_PATH}; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
}

function callbackState(url: URL): string | undefined {
  const state = url.searchParams.get("state");
  return state && STATE_PATTERN.test(state) ? state : undefined;
}

function readPickCookie(
  request: Request,
  state: string,
): PickCookie | undefined {
  const value = readCookie(request, `${PICK_COOKIE_PREFIX}${state}`);
  if (!value) return undefined;
  try {
    return pickCookieSchema.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
  } catch {
    return undefined;
  }
}

export function isGooglePickCallback(request: Request): boolean {
  const url = new URL(request.url);
  if (url.pathname !== CALLBACK_PATH) return false;
  if (url.searchParams.has("picked_file_ids")) return true;
  if (url.searchParams.get("scope")?.trim() === DRIVE_FILE_SCOPE) return true;
  const state = callbackState(url);
  return state !== undefined && readPickCookie(request, state) !== undefined;
}

function failedPage(message: string, threadId?: string, status = 400) {
  return htmlPage(
    "File not attached",
    `<p>${escapeHtml(message)}</p>` +
      (threadId
        ? `<p><a href="${escapeHtml(threadPath(threadId))}">Back to the thread</a></p>`
        : ""),
    { status },
  );
}

async function confirmPick(input: {
  context: PluginApiRouteRequestContext | undefined;
  messages: PluginWebMessages;
  request: Request;
}): Promise<Response> {
  const threadId = new URL(input.request.url).searchParams
    .get("thread_id")
    ?.trim();
  if (!threadId) {
    return failedPage("This link names no thread. Ask for a new link.");
  }
  const target = await input.messages.check({
    context: input.context,
    threadId,
  });
  if (target.status === "rejected") {
    return failedPage(target.error, threadId, 403);
  }
  const title = target.title ? `“${target.title}”` : "this thread";
  const audience =
    target.visibility === "public"
      ? "Anyone who can read this public thread can open the file."
      : "Only participants of this private thread can open the file.";
  return htmlPage(
    "Add a Drive file",
    `<p>Pick one file from your Google Drive. A copy goes to ${escapeHtml(title)} as your message. ${audience}</p>` +
      `<form method="post">` +
      `<input type="hidden" name="thread_id" value="${escapeHtml(threadId)}">` +
      `<button type="submit">Choose a file in Google Drive</button>` +
      `</form>` +
      `<p><a href="${escapeHtml(threadPath(threadId))}">Back to the thread</a></p>`,
  );
}

async function startPick(input: {
  config: GoogleConfig;
  context: PluginApiRouteRequestContext | undefined;
  email: string;
  messages: PluginWebMessages;
  request: Request;
}): Promise<Response> {
  const origins = new Set([
    new URL(input.request.url).origin,
    new URL(googleRouteUrl(input.request, "/")).origin,
  ]);
  if (!origins.has(input.request.headers.get("origin") ?? "")) {
    return failedPage("Open the link again.", undefined, 403);
  }
  const form = await input.request.formData().catch(() => undefined);
  const threadId = form?.get("thread_id");
  if (typeof threadId !== "string" || !threadId.trim()) {
    return failedPage("This link names no thread. Ask for a new link.");
  }
  const target = await input.messages.check({
    context: input.context,
    threadId: threadId.trim(),
  });
  if (target.status === "rejected") {
    return failedPage(target.error, threadId, 403);
  }
  const signIn = createGoogleSignInRequest();
  const cookie: PickCookie = {
    codeVerifier: signIn.codeVerifier,
    threadId: threadId.trim(),
  };
  return new Response(null, {
    status: 303,
    headers: {
      "Cache-Control": "no-store",
      Location: googlePickAuthorizationUrl({
        config: input.config,
        loginHint: input.email,
        redirectUri: googleRouteUrl(input.request, CALLBACK_PATH),
        request: signIn,
      }),
      "Set-Cookie": pickCookie(
        signIn.state,
        Buffer.from(JSON.stringify(cookie)).toString("base64url"),
        PICK_MAX_AGE_SECONDS,
      ),
    },
  });
}

async function finishPick(input: {
  config: GoogleConfig;
  context: PluginApiRouteRequestContext | undefined;
  log: PluginLogger;
  messages: PluginWebMessages;
  request: Request;
}): Promise<Response> {
  const url = new URL(input.request.url);
  const state = callbackState(url);
  const pending = state ? readPickCookie(input.request, state) : undefined;
  if (!state || !pending) {
    return failedPage(
      "This pick already finished or expired. Check the thread, or ask for a new link.",
    );
  }
  const clearCookie = pickCookie(state, "", 0);
  const page = (response: Response) => {
    response.headers.append("Set-Cookie", clearCookie);
    return response;
  };
  if (url.searchParams.get("error")) {
    return page(
      failedPage(
        "Google did not finish. No file was picked.",
        pending.threadId,
      ),
    );
  }
  const code = url.searchParams.get("code");
  const fileId = url.searchParams.get("picked_file_ids")?.split(",")[0];
  if (!code || !fileId) {
    return page(
      failedPage("Google returned no picked file.", pending.threadId),
    );
  }

  try {
    const accessToken = await exchangeGooglePickCode({
      code,
      codeVerifier: pending.codeVerifier,
      config: input.config,
      redirectUri: googleRouteUrl(input.request, CALLBACK_PATH),
    });
    const file = await openPickedFile({ accessToken, fileId });
    const result = await input.messages.send({
      context: input.context,
      files: [file],
      idempotencyKey: `google-pick:${state}`,
      message: "",
      threadId: pending.threadId,
    });
    if (result.status === "rejected") {
      return page(failedPage(result.error, pending.threadId));
    }
    return page(
      htmlPage(
        "File attached",
        `<p><code>${escapeHtml(file.filename)}</code> is in the thread.</p>` +
          `<p><a class="button" href="${escapeHtml(threadPath(pending.threadId))}">Open the thread</a></p>`,
      ),
    );
  } catch (error) {
    if (error instanceof GooglePickError) {
      return page(failedPage(error.message, pending.threadId));
    }
    input.log.error("Google Drive pick failed", {}, error);
    return page(
      failedPage(
        "Something went wrong while copying the file. Ask for a new link and try again.",
        pending.threadId,
        500,
      ),
    );
  }
}

export function createGooglePickRoutes(input: {
  config: GoogleConfig;
  log: PluginLogger;
  messages: PluginWebMessages;
}): PluginRouteApp {
  return {
    async fetch(request, context) {
      const email = viewerEmail(context);
      if (!email) {
        return htmlPage(
          "Add a Drive file",
          "<p>Sign in to the dashboard, then open the link again.</p>",
          { status: 401 },
        );
      }
      const route = `${request.method} ${new URL(request.url).pathname}`;
      switch (route) {
        case "GET /pick/start":
          return await confirmPick({ ...input, context, request });
        case "POST /pick/start":
          return await startPick({ ...input, context, email, request });
        case `GET ${CALLBACK_PATH}`:
          return await finishPick({ ...input, context, request });
        default:
          return new Response("Not found", { status: 404 });
      }
    },
  };
}
