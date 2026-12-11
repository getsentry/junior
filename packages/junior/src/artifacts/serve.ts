import { and, eq } from "drizzle-orm";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorArtifactVersions } from "@/db/schema/artifacts";
import type { ArtifactManifest } from "./types";
import { artifactFileKey } from "./upload";

// Path prefix of an artifact's built files: the Vite `base` of its build.
function artifactAssetsPath(slug: string): string {
  return `/_a/${slug}/`;
}

function notFound(): Response {
  return new Response("Not Found", {
    status: 404,
    headers: {
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}

async function publishedManifest(
  db: JuniorSqlDatabase,
  slug: string,
): Promise<ArtifactManifest | undefined> {
  const [row] = await db
    .db()
    .select({ manifest: juniorArtifactVersions.manifest })
    .from(juniorArtifactVersions)
    .where(
      and(
        eq(juniorArtifactVersions.slug, slug),
        eq(juniorArtifactVersions.published, true),
      ),
    );
  return row?.manifest;
}

/**
 * Serve the published version of one artifact to a signed-in person. `/`
 * is its `index.html`, and its other files serve under
 * `artifactAssetsPath`. An artifact with no published version serves
 * nothing.
 */
export async function serveArtifact(args: {
  db: JuniorSqlDatabase;
  /** Origin of the dashboard, the only page that may frame the artifact. */
  dashboardOrigin: string;
  request: Request;
  slug: string;
  storage: Pick<AttachmentStorage, "get">;
}): Promise<Response> {
  const { request, slug } = args;
  if (request.method !== "GET") return notFound();
  const { pathname } = new URL(request.url);
  const assets = artifactAssetsPath(slug);
  const filePath =
    pathname === "/"
      ? "index.html"
      : pathname.startsWith(assets)
        ? pathname.slice(assets.length)
        : undefined;
  if (!filePath) return notFound();
  const manifest = await publishedManifest(args.db, slug);
  const file =
    manifest && Object.hasOwn(manifest, filePath)
      ? manifest[filePath]
      : undefined;
  if (!file) return notFound();
  const etag = `"${file.sha256}"`;
  const headers = new Headers({
    // Vite names the files in `assets/` by content hash, so they never
    // change. Every other file, `index.html` too, is checked on each use, so
    // a publish or unpublish takes effect at once.
    "cache-control": filePath.startsWith("assets/")
      ? "private, max-age=31536000, immutable"
      : "private, no-cache",
    etag,
    "x-content-type-options": "nosniff",
  });
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  const body = await args.storage.get(artifactFileKey(slug, file.sha256));
  if (!body) {
    throw new Error(`Artifact ${slug} is missing the stored file ${filePath}`);
  }
  headers.set("content-length", String(file.bytes));
  headers.set("content-type", file.contentType);
  if (file.contentType.startsWith("text/html")) {
    headers.set(
      "content-security-policy",
      `frame-ancestors 'self' ${args.dashboardOrigin}`,
    );
  }
  return new Response(body, { headers });
}
