/**
 * Inline head script that starts the Inbox list read on `/inbox` and `/`,
 * which redirects there, while the browser still downloads the client. It
 * follows the contract of `conversationOpenScript`, and must ask for the
 * exact path of the `useBuildInboxData` To do read.
 */
export function inboxOpenScript(basePath: string): string {
  return `(function () {
  var base = ${JSON.stringify(basePath)};
  var path = window.location.pathname;
  if (base !== "/") {
    if (path === base) path = "/";
    else if (path.indexOf(base + "/") === 0) path = path.slice(base.length);
    else return;
  }
  if (path !== "/" && path !== "/inbox") return;
  var url = "/api/inbox-items?for=viewer&sort=waiting";
  var headers = {};
  ["sentry-trace", "baggage"].forEach(function (name) {
    var meta = document.querySelector('meta[name="' + name + '"]');
    if (meta && meta.content) headers[name] = meta.content;
  });
  var response = window.fetch(url, {
    credentials: "same-origin",
    headers: headers,
  });
  response.catch(function () {});
  window.__JUNIOR_DASHBOARD_EARLY_RESPONSE__ = { path: url, response: response };
})();`;
}
