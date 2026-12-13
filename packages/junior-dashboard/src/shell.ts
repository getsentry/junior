import { existsSync, readFileSync } from "node:fs";
import type { BrowserSentryConfig } from "@sentry/junior/instrumentation";
import type { DashboardBootstrap } from "./api/schema";
import {
  dashboardAvatarHeaderAsset,
  dashboardFaviconAsset,
  dashboardInstallIconAsset,
} from "./assets";
import {
  threadOpenDetailScript,
  threadOpenScript,
  type ThreadOpenDetail,
} from "./thread-open";
import { dashboardRainbowProgressClass } from "./dashboardLoader";
import { inboxOpenScript } from "./inbox-open";
import {
  DASHBOARD_ASSETS_PATH,
  dashboardClientBuildName,
  readDashboardClientManifest,
} from "./public-assets";
import { DASHBOARD_THEME_COLORS, DASHBOARD_THEME_SCRIPT } from "./theme";

export const DASHBOARD_AVATAR_HEADER_PATH = "/_junior/dashboard/avatar.png";
export const DASHBOARD_INSTALL_ICON_PATH = "/_junior/dashboard/icon-512.png";
export const DASHBOARD_MANIFEST_PATH =
  "/_junior/dashboard/manifest.webmanifest";
const DASHBOARD_THEME_COLOR = DASHBOARD_THEME_COLORS.dark;
const DASHBOARD_BACKGROUND_COLOR = "#000000";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function stylesheetLink(): string {
  const { stylesheet } = readDashboardClientManifest();
  return `<link rel="stylesheet" href="${DASHBOARD_ASSETS_PATH}/${stylesheet}" />`;
}

function readDashboardColorIcon(): ArrayBuffer {
  const embeddedAsset = dashboardInstallIconAsset || dashboardAvatarHeaderAsset;
  if (embeddedAsset) {
    return Uint8Array.from(Buffer.from(embeddedAsset, "base64")).buffer;
  }

  const assetUrl = new URL("./assets/junior-avatar.png", import.meta.url);
  if (!existsSync(assetUrl)) {
    throw new Error("Dashboard color icon was not found");
  }
  return Uint8Array.from(readFileSync(assetUrl)).buffer;
}

/** Load the dashboard header avatar image. */
export function readDashboardAvatarHeader(): ArrayBuffer {
  return readDashboardColorIcon();
}

function readDashboardInstallIcon(): ArrayBuffer {
  return readDashboardColorIcon();
}

/** Use the exact registered dashboard base path so installed launches do not 404. */
function dashboardStartUrl(basePath: string): string {
  return basePath;
}

/** List the browser page paths served by the authenticated dashboard shell. */
export function dashboardPagePaths(
  basePath: string,
): Array<{ nested?: boolean; path: string }> {
  return [
    { path: basePath },
    {
      path: basePath === "/" ? "/admin" : `${basePath}/admin`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/code" : `${basePath}/code`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/conversations" : `${basePath}/conversations`,
    },
    {
      path: basePath === "/" ? "/inbox" : `${basePath}/inbox`,
    },
    {
      path: basePath === "/" ? "/review" : `${basePath}/review`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/people" : `${basePath}/people`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/locations" : `${basePath}/locations`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/system" : `${basePath}/system`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/automations" : `${basePath}/automations`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/tasks" : `${basePath}/tasks`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/memories" : `${basePath}/memories`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/settings" : `${basePath}/settings`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/spaces" : `${basePath}/spaces`,
    },
    {
      nested: true,
      path: basePath === "/" ? "/plugins" : `${basePath}/plugins`,
    },
  ];
}

/** Serve the installable web app manifest for the dashboard shell. */
export function renderManifest(basePath: string, agentName: string): Response {
  const startUrl = dashboardStartUrl(basePath);
  return new Response(
    JSON.stringify({
      background_color: DASHBOARD_BACKGROUND_COLOR,
      description: `${agentName} dashboard`,
      display: "standalone",
      icons: [
        {
          purpose: "any",
          sizes: "512x512",
          src: DASHBOARD_INSTALL_ICON_PATH,
          type: "image/png",
        },
      ],
      name: agentName,
      scope: startUrl,
      short_name: agentName,
      start_url: startUrl,
      theme_color: DASHBOARD_THEME_COLOR,
    }),
    {
      headers: {
        "cache-control": "public, max-age=0, must-revalidate",
        "content-type": "application/manifest+json",
      },
    },
  );
}

/** Serve the install icon used by the dashboard shell. */
export function renderInstallIcon(): Response {
  return new Response(readDashboardInstallIcon(), {
    headers: {
      "cache-control": "public, max-age=0, must-revalidate",
      "content-type": "image/png",
    },
  });
}

function scriptJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

// The browser SDK reads these meta tags to continue the trace of the request
// that served this page, so its pageload span joins the server spans.
function renderSentryHead(sentry: BrowserSentryConfig | undefined): string {
  if (!sentry) return "";
  const { baggage, sentryTrace, ...options } = sentry;
  return [
    sentryTrace &&
      `<meta name="sentry-trace" content="${escapeHtml(sentryTrace)}" />`,
    baggage && `<meta name="baggage" content="${escapeHtml(baggage)}" />`,
    `<script>window.__JUNIOR_DASHBOARD_SENTRY__ = ${scriptJson(options)};</script>`,
  ]
    .filter(Boolean)
    .join("\n  ");
}

// Send the shell at once and the tail when it is ready, so the browser loads
// the client while the server still reads what the tail holds.
function streamDocument(
  shell: string,
  tail: Promise<string>,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let cancelled = false;
  return new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(shell));
      void tail.then((text) => {
        // The browser can leave before the tail is ready.
        if (cancelled) return;
        controller.enqueue(encoder.encode(text));
        controller.close();
      });
    },
    cancel() {
      cancelled = true;
    },
  });
}

/**
 * Render the authenticated dashboard HTML shell. With `threadDetail`,
 * the document streams, and its end hands that read to the client.
 */
export function renderDashboard(
  basePath: string,
  agentName: string,
  {
    bootstrap,
    conversationDetail,
    sentry,
  }: {
    bootstrap?: DashboardBootstrap | undefined;
    conversationDetail?: Promise<ThreadOpenDetail | undefined>;
    sentry?: BrowserSentryConfig | undefined;
  } = {},
): Response {
  const encodedAgentName = scriptJson(agentName);
  const bootstrapScript = bootstrap
    ? `window.__JUNIOR_DASHBOARD_BOOTSTRAP__ = ${scriptJson(bootstrap)};`
    : "";
  const client = readDashboardClientManifest();
  // Without these hints, the browser finds the chunks only after the entry
  // has downloaded and parsed, and the fonts only after the stylesheet has.
  const clientPreloads = [
    ...client.imports.map(
      (file) =>
        `<link rel="modulepreload" href="${DASHBOARD_ASSETS_PATH}/${file}" />`,
    ),
    ...client.fonts.map(
      (file) =>
        `<link rel="preload" href="${DASHBOARD_ASSETS_PATH}/${file}" as="font" type="font/woff2" crossorigin />`,
    ),
  ].join("\n  ");
  const shell = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
  <meta name="theme-color" content="${DASHBOARD_THEME_COLOR}" />
  <script>${DASHBOARD_THEME_SCRIPT}</script>
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-title" content="${escapeHtml(agentName)}" />
  <link rel="manifest" href="${DASHBOARD_MANIFEST_PATH}" />
  <link rel="icon" href="/favicon.ico" type="image/png" />
  <link rel="apple-touch-icon" href="${DASHBOARD_INSTALL_ICON_PATH}" />
  ${renderSentryHead(sentry)}
  <script>${threadOpenScript(basePath, Boolean(conversationDetail))}</script>
  <script>${inboxOpenScript(basePath)}</script>
  ${stylesheetLink()}
  ${clientPreloads}
  <title>${escapeHtml(agentName)}</title>
</head>
<body class="m-0 bg-dashboard-ink text-dashboard-text-solid [color-scheme:var(--dashboard-color-scheme,dark)]">
  <div id="dashboard-root">
    <main class="grid min-h-screen place-items-center bg-dashboard-ink px-4 py-8 font-sans text-dashboard-text-solid md:px-8" aria-busy="true">
      <section class="grid w-full max-w-lg grid-cols-[auto_minmax(0,1fr)] items-center gap-3 border border-dashboard-border-emphasis bg-dashboard-surface-raised p-4">
        <div class="grid size-9 shrink-0 select-none place-items-center bg-dashboard-ink text-sm font-black leading-none text-dashboard-text-solid">Jr</div>
        <div class="min-w-0">
          <div class="font-bold">Loading ${escapeHtml(agentName)}</div>
          <div class="${dashboardRainbowProgressClass} mt-3 h-1.5 w-full" role="progressbar" aria-label="Loading ${escapeHtml(agentName)}"></div>
        </div>
      </section>
    </main>
  </div>
  <script>
    window.__JUNIOR_DASHBOARD_BASE_PATH__ = ${JSON.stringify(basePath)};
    window.__JUNIOR_DASHBOARD_AGENT_NAME__ = ${encodedAgentName};
    window.__JUNIOR_DASHBOARD_BUILD__ = ${JSON.stringify(dashboardClientBuildName(client))};
    ${bootstrapScript}
    (function () {
      function escapeHtml(value) {
        return String(value)
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#039;");
      }
      function errorText(error) {
        if (!error) return "Unknown dashboard error";
        if (typeof error === "string") return error;
        if (error.stack) return error.stack;
        if (error.message) return error.message;
        try {
          return JSON.stringify(error, null, 2);
        } catch (_error) {
          return String(error);
        }
      }
      window.__JUNIOR_DASHBOARD_SHOW_ERROR__ = function (error) {
        var root = document.getElementById("dashboard-root");
        if (!root) return;
        root.innerHTML =
          '<main class="grid min-h-screen place-items-center bg-dashboard-ink p-8 text-dashboard-text-solid">' +
          '<section class="w-full max-w-5xl border border-rose-400/50 bg-dashboard-surface-raised p-5 font-sans">' +
          '<div class="font-mono text-xs uppercase leading-none text-dashboard-text-faint">Dashboard Error</div>' +
          '<h1 class="mt-2 text-3xl font-bold leading-tight tracking-normal">' + escapeHtml(window.__JUNIOR_DASHBOARD_AGENT_NAME__) + ' failed to render</h1>' +
          '<p class="my-4 max-w-3xl text-dashboard-text-subtle">The dashboard hit a client-side exception. The stack trace is shown here so the page does not fail blank.</p>' +
          '<pre class="max-h-[60vh] overflow-auto whitespace-pre-wrap break-words border border-dashboard-border-strong bg-dashboard-ink p-4 font-mono text-sm leading-relaxed text-dashboard-text-solid">' +
          escapeHtml(errorText(error)) +
          "</pre></section></main>";
      };
      window.addEventListener("error", function (event) {
        // Browsers report a ResizeObserver loop as an error event with no
        // error object. Layout continues, so it must not replace the page.
        if (!event.error && /^ResizeObserver loop/.test(event.message)) return;
        window.__JUNIOR_DASHBOARD_SHOW_ERROR__(event.error || event.message);
      });
      window.addEventListener("unhandledrejection", function (event) {
        window.__JUNIOR_DASHBOARD_SHOW_ERROR__(event.reason);
      });
    })();
  </script>
  <script type="module" async src="${DASHBOARD_ASSETS_PATH}/${client.entry}"></script>`;
  const end = `
</body>
</html>`;
  // The entry module is `async`, so it runs as soon as it loads. A deferred
  // module would wait for the whole document, and so for the streamed detail.
  return new Response(
    conversationDetail
      ? streamDocument(
          shell,
          conversationDetail.then(
            (detail) =>
              `\n  <script>${threadOpenDetailScript(detail)}</script>${end}`,
          ),
        )
      : shell + end,
    {
      headers: {
        "cache-control": "no-store",
        "content-type": "text/html; charset=utf-8",
      },
    },
  );
}

function readDashboardFavicon(): ArrayBuffer {
  if (dashboardFaviconAsset) {
    return Uint8Array.from(Buffer.from(dashboardFaviconAsset, "base64")).buffer;
  }

  const assetUrl = new URL("./assets/junior-favicon.png", import.meta.url);
  if (!existsSync(assetUrl)) {
    throw new Error("Dashboard favicon was not found");
  }
  return Uint8Array.from(readFileSync(assetUrl)).buffer;
}

/** Serve the head-only dashboard favicon, which stays readable at 16px. */
export function renderFavicon(): Response {
  return new Response(readDashboardFavicon(), {
    headers: {
      "cache-control": "public, max-age=0, must-revalidate",
      "content-type": "image/png",
    },
  });
}

/** Render a browser-readable access denied page for blocked dashboard users. */
export function renderForbiddenPage(agentName: string): Response {
  return new Response(
    `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover, interactive-widget=resizes-content" />
  <title>${escapeHtml(agentName)} access denied</title>
  <script>${DASHBOARD_THEME_SCRIPT}</script>
  ${stylesheetLink()}
</head>
<body class="m-0 bg-dashboard-ink font-sans text-dashboard-text-solid [color-scheme:var(--dashboard-color-scheme,dark)]">
  <main class="grid min-h-screen place-items-center p-8">
    <section class="max-w-lg border-l-4 border-rose-400 pl-4">
      <h1 class="m-0 mb-3 text-3xl font-bold leading-tight">Access denied</h1>
      <p class="m-0 leading-relaxed text-dashboard-text-subtle">Your Google account is authenticated, but it is not allowed to use this ${escapeHtml(agentName)} dashboard.</p>
    </section>
  </main>
</body>
</html>`,
    {
      headers: {
        "cache-control": "no-store",
        "content-type": "text/html; charset=utf-8",
      },
      status: 403,
    },
  );
}
