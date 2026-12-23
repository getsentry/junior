import { and, eq, like } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  juniorArtifactPreviews,
  juniorArtifactVersions,
} from "@/db/schema/artifacts";
import { readVisibleArtifactPreview } from "./preview";
import { readArtifactSession } from "./sign-in";
import type { ArtifactManifest } from "@/db/artifact";
import { artifactFileKey } from "./upload";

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

async function readPublishedManifest(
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

async function readVersionManifest(
  app: Pick<BaseContext, "config" | "sql">,
  args: { commitPrefix: string; request: Request; slug: string },
): Promise<ArtifactManifest | undefined> {
  const { slug } = args;
  const host = new URL(args.request.url).host.toLowerCase();
  const session = readArtifactSession(app, args.request, host);
  if (!session) {
    throw new Error("Artifact sign-in let a request through without a session");
  }
  const preview = await readVisibleArtifactPreview(
    app.sql,
    slug,
    session.userId,
  );
  if (!preview) return undefined;
  const rows = await app.sql
    .db()
    .select({ manifest: juniorArtifactVersions.manifest })
    .from(juniorArtifactVersions)
    .where(
      and(
        eq(juniorArtifactVersions.slug, slug),
        like(juniorArtifactVersions.commitSha, `${args.commitPrefix}%`),
      ),
    )
    .limit(2);
  if (rows.length > 0) return rows.length === 1 ? rows[0]!.manifest : undefined;
  const tree = preview.draftBuildTree;
  if (!tree?.startsWith(args.commitPrefix)) return undefined;
  const [draft] = await app.sql
    .db()
    .select({ manifest: juniorArtifactPreviews.draftBuildManifest })
    .from(juniorArtifactPreviews)
    .where(
      and(
        eq(juniorArtifactPreviews.slug, slug),
        eq(juniorArtifactPreviews.draftBuildTree, tree),
      ),
    );
  return draft?.manifest ?? undefined;
}

export async function readHostManifest(
  app: Pick<BaseContext, "config" | "sql">,
  host: { request: Request; slug: string; version?: string },
): Promise<ArtifactManifest | undefined> {
  return host.version
    ? await readVersionManifest(app, {
        commitPrefix: host.version,
        request: host.request,
        slug: host.slug,
      })
    : await readPublishedManifest(app.sql, host.slug);
}

export async function serveArtifact(args: {
  cdnCache: boolean;
  dashboardOrigin: string;
  readManifest(): Promise<ArtifactManifest | undefined>;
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
  const manifest = await args.readManifest();
  const file =
    manifest && Object.hasOwn(manifest, filePath)
      ? manifest[filePath]
      : undefined;
  if (!file) return notFound();
  const etag = `"${file.sha256}"`;
  const headers = new Headers({
    "cache-control": filePath.startsWith("assets/")
      ? "private, max-age=31536000, immutable"
      : "private, no-cache",
    etag,
    "x-content-type-options": "nosniff",
  });
  if (args.cdnCache && filePath.startsWith("assets/")) {
    headers.set("cdn-cache-control", "public, max-age=31536000, immutable");
  }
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
