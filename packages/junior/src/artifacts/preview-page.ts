import { randomBytes } from "node:crypto";
import { escapeHtml, renderHtmlPage } from "@/api/html";
import { ARTIFACT_SIGN_IN_BLOCKED_MESSAGE } from "./open-path";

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
