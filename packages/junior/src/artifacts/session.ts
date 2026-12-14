/**
 * The artifact host session cookie, as both the Nitro function and the edge
 * check read it. It uses only Web APIs, so Routing Middleware can load it.
 */
import * as z from "zod";

export const ARTIFACT_SESSION_COOKIE = "__Host-junior-artifact";
/** What a session signature signs ahead of its payload. */
export const ARTIFACT_SESSION_CONTEXT = "junior-artifact-session";
const DEV_PREFIX = "dev--";
/** Hex digits of the commit in a version host. */
export const VERSION_HOST_COMMIT_LENGTH = 7;
// `<short commit>--<slug>`: one saved version. A slug has no `--`.
const VERSION_LABEL_RE = new RegExp(
  `^([0-9a-f]{${VERSION_HOST_COMMIT_LENGTH}})--(.+)$`,
);
// Same rule as the `junior_artifacts` slug check.
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

export const artifactSessionSchema = z.strictObject({
  exp: z.number(),
  host: z.string(),
  userId: z.string(),
});

/**
 * Return the artifact that a request host names, or nothing when the host is
 * not one label under the artifact domain. `dev--<slug>` is the artifact's
 * dev preview, and `<short commit>--<slug>` is one of its saved versions.
 */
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

/** Return the parts of the session cookie that a request sends. */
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

/** Return the bytes of a base64url cookie part, or undefined. */
export function base64UrlBytes(
  value: string,
): Uint8Array<ArrayBuffer> | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return undefined;
  try {
    const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    // A length that no base64 has.
    return undefined;
  }
}

/**
 * Return the person of a session whose signature checks out, when it is for
 * this host and has not expired.
 */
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
