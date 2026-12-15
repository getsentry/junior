import {
  ARTIFACT_SESSION_CONTEXT,
  base64UrlBytes,
  parseArtifactHost,
  readSessionCookie,
  readSessionPayload,
} from "./session";

function refuse(status: 401 | 404): Response {
  return new Response(status === 401 ? "Unauthorized" : "Not Found", {
    status,
    headers: { "cache-control": "no-store" },
  });
}

export async function checkArtifactFileRequest(
  request: Request,
  options: { domain: string; secret: string },
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const host = url.host.toLowerCase();
  const artifact = parseArtifactHost(host, options.domain);
  if (!artifact) return refuse(404);
  if (!artifact.dev && !url.pathname.startsWith(`/_a/${artifact.slug}/`)) {
    return refuse(404);
  }
  const cookie = readSessionCookie(request);
  const signature = cookie && base64UrlBytes(cookie.signature);
  if (!cookie || !signature) return refuse(401);
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(options.secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const signed = await crypto.subtle.verify(
    "HMAC",
    key,
    signature,
    encoder.encode(`${ARTIFACT_SESSION_CONTEXT}:${cookie.payload}`),
  );
  return signed && readSessionPayload(cookie.payload, host)
    ? undefined
    : refuse(401);
}
