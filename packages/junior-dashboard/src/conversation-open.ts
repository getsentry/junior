/** Browser storage key for where a Conversation opens: unread or latest. */
export const CONVERSATION_START_POSITION_STORAGE_KEY =
  "junior:conversation:start-position";

/**
 * A detail response that the server read for the page, written at the end
 * of the page document (`conversationOpenDetailScript`).
 */
export interface ConversationOpenDetail {
  body: string;
  headers: Array<[string, string]>;
  path: string;
}

/**
 * The first detail read of the Conversation page at `pathname`, for a reader
 * who opens at the unread page, or undefined when the path is not a
 * Conversation page. It matches the path that `conversationOpenScript` asks
 * for.
 */
export function conversationOpenReadPath(
  basePath: string,
  pathname: string,
): string | undefined {
  let path = pathname;
  if (basePath !== "/") {
    if (!path.startsWith(`${basePath}/`)) return undefined;
    path = path.slice(basePath.length);
  }
  const match = /^\/conversations\/([^/]+)$/.exec(path);
  if (!match?.[1] || match[1] === "new") return undefined;
  let id = match[1];
  try {
    id = decodeURIComponent(id);
  } catch {}
  return `/api/conversations/${encodeURIComponent(id)}?unreadPage=true&mailbox=true`;
}

/**
 * Inline head script that starts the first detail read of a Conversation
 * page while the browser still downloads the client. Without it, that read
 * starts only after the entry module runs.
 *
 * It must ask for the exact path of the client's first read
 * (`readConversationData` with the mailbox and, by the start position, the
 * unread page). `readDashboardResponse` takes the response only for that
 * path, so a drift costs one extra read, not wrong data. The trace headers
 * join the read to the trace of the page request, as the browser SDK would.
 * Place it after the Sentry meta tags and before the stylesheet link: an
 * inline script after a stylesheet waits until the CSS loads.
 */
export function conversationOpenScript(
  basePath: string,
  detailFollows: boolean,
): string {
  return `(function () {
  var base = ${JSON.stringify(basePath)};
  var path = window.location.pathname;
  if (base !== "/") {
    if (path.indexOf(base + "/") !== 0) return;
    path = path.slice(base.length);
  }
  var match = path.match(/^\\/conversations\\/([^/]+)$/);
  if (!match || match[1] === "new") return;
  var id = match[1];
  try {
    id = decodeURIComponent(id);
  } catch (_error) {}
  var unread = true;
  try {
    var stored = window.localStorage.getItem(${JSON.stringify(CONVERSATION_START_POSITION_STORAGE_KEY)});
    unread = !(stored && JSON.parse(stored) === "latest");
  } catch (_error) {}
  var url =
    "/api/conversations/" +
    encodeURIComponent(id) +
    (unread ? "?unreadPage=true&mailbox=true" : "?mailbox=true");
  function read() {
    var headers = {};
    ["sentry-trace", "baggage"].forEach(function (name) {
      var meta = document.querySelector('meta[name="' + name + '"]');
      if (meta && meta.content) headers[name] = meta.content;
    });
    return window.fetch(url, {
      credentials: "same-origin",
      headers: headers,
    });
  }
  var response =
    unread && ${JSON.stringify(detailFollows)}
      ? new Promise(function (resolve) {
          function take(detail) {
            if (window.__JUNIOR_DASHBOARD_EARLY_DETAIL__ !== take) return;
            delete window.__JUNIOR_DASHBOARD_EARLY_DETAIL__;
            resolve(
              detail && detail.path === url
                ? new Response(detail.body, { headers: detail.headers })
                : read(),
            );
          }
          window.__JUNIOR_DASHBOARD_EARLY_DETAIL__ = take;
          document.addEventListener("DOMContentLoaded", function () {
            take();
          });
        })
      : read();
  // The client reports a failed read. Until it takes the response, a failure
  // must not reach the page's unhandledrejection handler.
  response.catch(function () {});
  window.__JUNIOR_DASHBOARD_EARLY_RESPONSE__ = { path: url, response: response };
})();`;
}

/**
 * Inline script at the end of the page document that hands the server's
 * detail read to `conversationOpenScript`, which waits for it when called
 * with `detailFollows`. With no detail, the page reads it itself. `<` is
 * escaped, so the body cannot end the script element.
 */
export function conversationOpenDetailScript(
  detail: ConversationOpenDetail | undefined,
): string {
  const value = detail ? JSON.stringify(detail).replace(/</g, "\\u003c") : "";
  return `window.__JUNIOR_DASHBOARD_EARLY_DETAIL__ && window.__JUNIOR_DASHBOARD_EARLY_DETAIL__(${value});`;
}
