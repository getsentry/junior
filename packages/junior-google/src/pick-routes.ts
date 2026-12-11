/**
 * Routes that attach a Drive file that a signed-in person picks to a
 * Conversation. `/pick/start` opens the Google Picker in consent, and
 * `/pick/callback` downloads the picked file and sends it as their Message.
 */
import type {
  PluginApiRouteRequestContext,
  PluginRouteApp,
  PluginWebMessages,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GoogleConfig } from "./config";
import {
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

const PICK_COOKIE = "junior_google_pick";
const PICK_MAX_AGE_SECONDS = 600;
// The admin sign-in callback, so the OAuth client needs no new redirect URI.
// `isGooglePickCallback` tells the two apart by the pick cookie's state.
const CALLBACK_PATH = "/oauth/callback";
const PICK_COOKIE_PATH = `${GOOGLE_PLUGIN_ROUTE_PREFIX}${CALLBACK_PATH}`;

const pickCookieSchema = z.object({
  codeVerifier: z.string().min(1),
  conversationId: z.string().min(1),
  state: z.string().min(1),
});

type PickCookie = z.infer<typeof pickCookieSchema>;

/** Dashboard link to the Conversation that the file goes to. */
function conversationPath(conversationId: string): string {
  return `/conversations/${encodeURIComponent(conversationId)}`;
}

/** Return the signed-in person's verified email, in lowercase. */
function viewerEmail(
  context: PluginApiRouteRequestContext | undefined,
): string | undefined {
  const user = context?.auth.user;
  const email = user?.email?.trim().toLowerCase();
  return email && user?.emailVerified === true ? email : undefined;
}

function pickCookie(value: string, maxAgeSeconds: number): string {
  return `${PICK_COOKIE}=${value}; Path=${PICK_COOKIE_PATH}; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;
}

function readPickCookie(request: Request): PickCookie | undefined {
  const value = readCookie(request, PICK_COOKIE);
  if (!value) return undefined;
  try {
    return pickCookieSchema.parse(
      JSON.parse(Buffer.from(value, "base64url").toString("utf8")),
    );
  } catch {
    return undefined;
  }
}

/** True for a callback that a pick in this browser started. */
export function isGooglePickCallback(request: Request): boolean {
  const url = new URL(request.url);
  const state = url.searchParams.get("state");
  return (
    url.pathname === CALLBACK_PATH &&
    state !== null &&
    readPickCookie(request)?.state === state
  );
}

function startPick(
  config: GoogleConfig,
  request: Request,
  email: string,
): Response {
  const conversationId = new URL(request.url).searchParams
    .get("conversation_id")
    ?.trim();
  if (!conversationId) {
    return htmlPage(
      "Pick a Drive file",
      "<p>This link names no conversation. Ask for a new link.</p>",
      { status: 400 },
    );
  }
  const signIn = createGoogleSignInRequest();
  const cookie: PickCookie = { ...signIn, conversationId };
  return new Response(null, {
    status: 302,
    headers: {
      "Cache-Control": "no-store",
      Location: googlePickAuthorizationUrl({
        config,
        loginHint: email,
        redirectUri: googleRouteUrl(request, CALLBACK_PATH),
        request: signIn,
      }),
      "Set-Cookie": pickCookie(
        Buffer.from(JSON.stringify(cookie)).toString("base64url"),
        PICK_MAX_AGE_SECONDS,
      ),
    },
  });
}

async function finishPick(input: {
  config: GoogleConfig;
  email: string;
  messages: PluginWebMessages;
  request: Request;
}): Promise<Response> {
  const url = new URL(input.request.url);
  const clearCookie = { "Set-Cookie": pickCookie("", 0) };
  const pending = readPickCookie(input.request);
  const failed = (message: string, status = 400) =>
    htmlPage(
      "File not attached",
      `<p>${escapeHtml(message)}</p>` +
        (pending
          ? `<p><a href="${escapeHtml(conversationPath(pending.conversationId))}">Back to the conversation</a></p>`
          : ""),
      { headers: clearCookie, status },
    );

  if (!pending || url.searchParams.get("state") !== pending.state) {
    return failed(
      "This link expired or did not start here. Ask for a new link.",
    );
  }
  if (url.searchParams.get("error")) {
    return failed("Google did not finish. No file was picked.");
  }
  const code = url.searchParams.get("code");
  const fileId = url.searchParams.get("picked_file_ids")?.split(",")[0];
  if (!code || !fileId) {
    return failed("Google returned no picked file.");
  }

  try {
    const redirectUri = googleRouteUrl(input.request, CALLBACK_PATH);
    const accessToken = await exchangeGooglePickCode({
      code,
      codeVerifier: pending.codeVerifier,
      config: input.config,
      redirectUri,
    });
    // The token lives only in this request. Junior keeps the bytes, not the
    // token.
    const file = await openPickedFile({ accessToken, fileId });
    const result = await input.messages.send({
      conversationId: pending.conversationId,
      files: [file],
      idempotencyKey: `google-pick:${pending.state}`,
      message: "",
      userEmail: input.email,
    });
    if (result.status === "rejected") {
      return failed(result.error);
    }
    return htmlPage(
      "File attached",
      `<p><code>${escapeHtml(file.filename)}</code> is in the conversation.</p>` +
        `<p><a class="button" href="${escapeHtml(conversationPath(pending.conversationId))}">Open the conversation</a></p>`,
      { headers: clearCookie },
    );
  } catch (error) {
    if (error instanceof GooglePickError) {
      return failed(error.message);
    }
    throw error;
  }
}

/** Create the Drive pick routes. Any signed-in person may use them. */
export function createGooglePickRoutes(input: {
  config: GoogleConfig;
  messages: PluginWebMessages;
}): PluginRouteApp {
  return {
    async fetch(request, context) {
      if (request.method !== "GET") {
        return new Response("Method not allowed", { status: 405 });
      }
      const email = viewerEmail(context);
      if (!email) {
        return htmlPage(
          "Pick a Drive file",
          "<p>Sign in to the dashboard, then open the link again.</p>",
          { status: 401 },
        );
      }
      switch (new URL(request.url).pathname) {
        case "/pick/start":
          return startPick(input.config, request, email);
        case CALLBACK_PATH:
          return await finishPick({ ...input, email, request });
        default:
          return new Response("Not found", { status: 404 });
      }
    },
  };
}
