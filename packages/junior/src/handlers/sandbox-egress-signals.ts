import type { AppContext } from "@/app/context-types";
import {
  parseSandboxEgressCredentialToken,
  readSandboxEgressSignals,
} from "@/chat/sandbox/egress/session";

const SANDBOX_EGRESS_TOKEN_HEADER = "x-junior-sandbox-egress-token";

function isLoopbackDevelopmentRequest(
  app: Pick<AppContext, "config">,
  request: Request,
): boolean {
  const hostname = new URL(request.url).hostname;
  return (
    app.config.development.enabled &&
    (hostname === "127.0.0.1" || hostname === "localhost")
  );
}

// A window bound from the query, in epoch milliseconds.
function windowBound(url: URL, name: string): number | undefined {
  const value = Number(url.searchParams.get(name));
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** Read one command's sandbox egress signals through the loopback dev server. */
export async function GET(
  app: Pick<AppContext, "config" | "state">,
  request: Request,
): Promise<Response> {
  if (!isLoopbackDevelopmentRequest(app, request)) {
    return new Response(null, { status: 404 });
  }
  const context = parseSandboxEgressCredentialToken(
    app,
    request.headers.get(SANDBOX_EGRESS_TOKEN_HEADER) ?? "",
  );
  if (!context) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const url = new URL(request.url);
  const startedAtMs = windowBound(url, "started_at_ms");
  const endedAtMs = windowBound(url, "ended_at_ms");
  if (startedAtMs === undefined || endedAtMs === undefined) {
    return Response.json({ error: "Invalid window" }, { status: 400 });
  }
  const { authRequired, permissionDenied } = await readSandboxEgressSignals(
    app,
    context.egressId,
    { startedAtMs, endedAtMs },
  );
  return Response.json({
    ...(authRequired ? { auth_required: authRequired } : undefined),
    ...(permissionDenied ? { permission_denied: permissionDenied } : undefined),
  });
}
