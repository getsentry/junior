export const CONVERSATION_START_POSITION_STORAGE_KEY =
  "junior:conversation:start-position";

export interface ThreadOpenDetail {
  body: string;
  headers: Array<[string, string]>;
  path: string;
}

export function threadOpenReadPath(threadId: string): string {
  return `/api/threads/${encodeURIComponent(threadId)}?unreadPage=true&mailbox=true`;
}

export function threadOpenScript(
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
    "/api/threads/" +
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

export function threadOpenDetailScript(
  detail: ThreadOpenDetail | undefined,
): string {
  const value = detail ? JSON.stringify(detail).replace(/</g, "\\u003c") : "";
  return `window.__JUNIOR_DASHBOARD_EARLY_DETAIL__ && window.__JUNIOR_DASHBOARD_EARLY_DETAIL__(${value});`;
}
