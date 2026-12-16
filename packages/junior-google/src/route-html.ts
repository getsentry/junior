export const GOOGLE_PLUGIN_ROUTE_PREFIX = "/api/plugins/google";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function htmlPage(
  title: string,
  body: string,
  init: { headers?: Record<string, string>; status?: number } = {},
): Response {
  return new Response(
    `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
      `<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;line-height:1.5}` +
      `code{background:#f3f3f3;padding:0 .2rem}a.button{display:inline-block;padding:.5rem 1rem;border:1px solid #333;border-radius:.4rem;text-decoration:none;color:inherit}</style>` +
      `</head><body><h1>${escapeHtml(title)}</h1>${body}</body></html>`,
    {
      status: init.status ?? 200,
      headers: {
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'",
        "Content-Type": "text/html; charset=utf-8",
        "Referrer-Policy": "no-referrer",
        ...init.headers,
      },
    },
  );
}

export function googleRouteUrl(request: Request, path: string): string {
  const base =
    process.env["JUNIOR_BASE_URL"]?.trim() || new URL(request.url).origin;
  return new URL(
    `${GOOGLE_PLUGIN_ROUTE_PREFIX}${path}`,
    base.endsWith("/") ? base : `${base}/`,
  ).toString();
}

export function readCookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      return rest.join("=");
    }
  }
  return undefined;
}
