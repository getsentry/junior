import * as z from "zod";

export const ARTIFACT_SESSION_COOKIE = "__Host-junior-artifact";
export const ARTIFACT_SESSION_CONTEXT = "junior-artifact-session";
const DEV_PREFIX = "dev--";
export const VERSION_HOST_COMMIT_LENGTH = 7;
const VERSION_LABEL_RE = new RegExp(
  `^([0-9a-f]{${VERSION_HOST_COMMIT_LENGTH}})--(.+)$`,
);
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const artifactSessionSchema = z.strictObject({
  exp: z.number(),
  host: z.string(),
  userId: z.string(),
});

export function parseArtifactHost(
  host: string | undefined,
  domain: string,
): { dev: boolean; slug: string; version?: string } | undefined {
  const name = host?.toLowerCase().replace(/:\d+$/, "");
  const suffix = `.${domain}`;
  if (!name?.endsWith(suffix)) return undefined;
  const label = name.slice(0, -suffix.length);
  const dev = label.startsWith(DEV_PREFIX);
  const version = dev ? undefined : VERSION_LABEL_RE.exec(label);
  const slug = dev
    ? label.slice(DEV_PREFIX.length)
    : version
      ? version[2]!
      : label;
  if (!SLUG_RE.test(slug) || slug.length > 58 || label.length > 63) {
    return undefined;
  }
  return version ? { dev, slug, version: version[1]! } : { dev, slug };
}

export function readSessionCookie(
  request: Request,
): { payload: string; signature: string } | undefined {
  const cookie = request.headers
    .get("cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${ARTIFACT_SESSION_COOKIE}=`))
    ?.slice(ARTIFACT_SESSION_COOKIE.length + 1);
  const [payload, signature, ...rest] = cookie?.split(".") ?? [];
  return payload && signature && rest.length === 0
    ? { payload, signature }
    : undefined;
}

export function base64UrlBytes(
  value: string,
): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return undefined;
  try {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return undefined;
  }
}

export function readSessionPayload(
  payload: string,
  host: string,
): { userId: string } | undefined {
  const bytes = base64UrlBytes(payload);
  if (!bytes) return undefined;
  let session: z.output<typeof artifactSessionSchema>;
  try {
    session = artifactSessionSchema.parse(
      JSON.parse(new TextDecoder().decode(bytes)),
    );
  } catch {
    return undefined;
  }
  return session.host === host && session.exp > Date.now()
    ? { userId: session.userId }
    : undefined;
}
