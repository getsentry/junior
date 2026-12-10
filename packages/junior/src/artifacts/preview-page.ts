import { escapeHtml, renderHtmlPage } from "@/api/html";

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
