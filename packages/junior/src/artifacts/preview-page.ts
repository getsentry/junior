import { randomBytes } from "node:crypto";
import { escapeHtml, renderHtmlPage } from "@/api/html";
import { ARTIFACT_SIGN_IN_BLOCKED_MESSAGE } from "./open-path";

/**
 * Tell a viewer that a dev preview's server is not running, and how to start
 * it again. It is a 503, so Vite's client keeps polling and reloads once a
 * new preview answers. The dashboard frames it, so frame-ancestors, not
 * X-Frame-Options, says where it may show.
 */
export function notRunningPage(args: {
  botName: string;
  conversationUrl: string | undefined;
  dashboardOrigin: string;
}): Response {
  const conversation = args.conversationUrl
    ? `<a href="${escapeHtml(args.conversationUrl)}" target="_top">its Conversation</a>`
    : "its Conversation";
  const response = renderHtmlPage({
    bodyHtml: `    <p>Its dev server stopped. Ask ${escapeHtml(args.botName)} in ${conversation} to open it again.</p>`,
    headers: {
      "content-security-policy": `frame-ancestors 'self' ${args.dashboardOrigin}`,
    },
    status: 503,
    title: "This dev preview is not running",
  });
  response.headers.delete("x-frame-options");
  return response;
}

/**
 * The page for a browser that dropped an artifact host's session cookie, such
 * as Safari in a frame. Signing in again would loop, or end at a sign-in page
 * that refuses to load in a frame. It tells the framing dashboard, which
 * offers a new tab, and links to one itself.
 */
export function signInBlockedPage(args: {
  dashboardOrigin: string;
  href: string;
}): Response {
  const nonce = randomBytes(16).toString("base64");
  const message = JSON.stringify({ type: ARTIFACT_SIGN_IN_BLOCKED_MESSAGE });
  const response = renderHtmlPage({
    bodyHtml: `    <p>This browser can't show it here.</p>
    <p><a href="${escapeHtml(args.href)}" target="_blank" rel="noopener">Open in a new tab</a></p>
    <script nonce="${nonce}">
      if (window.parent !== window) {
        window.parent.postMessage(${message}, ${JSON.stringify(args.dashboardOrigin)});
      }
    </script>`,
    headers: {
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; frame-ancestors 'self' ${args.dashboardOrigin}`,
      "referrer-policy": "no-referrer",
    },
    status: 401,
    title: "Open in a new tab",
  });
  response.headers.delete("x-frame-options");
  return response;
}
