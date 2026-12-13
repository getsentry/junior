import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as z from "zod";
import { dashboardClientManifest, dashboardPublicAssets } from "./assets";

/**
 * URL prefix for the content-hashed dashboard browser files. `juniorNitro()`
 * also serves `dist/public` here as immutable static assets, so every file
 * under this prefix must have a content hash in its name.
 */
export const DASHBOARD_ASSETS_PATH = "/_junior/dashboard/assets";

/** Path under the assets prefix of a content-hashed browser file. */
export const DASHBOARD_PUBLIC_ASSET_NAME =
  /^(?:chunks\/)?[A-Za-z0-9_-]+-[A-Za-z0-9]{8}\.(?:css|js|png|webp|woff2)$/;

/** File name of the content-hashed dashboard stylesheet. */
export const DASHBOARD_STYLESHEET_NAME = /^styles-[A-Z0-9]{8}\.css$/;

/** File name of the content-hashed client entry. */
export const DASHBOARD_CLIENT_ENTRY_NAME = /^dashboard-[A-Za-z0-9]{8}\.js$/;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/** Return true when a public asset is binary, so builds embed it as base64. */
export function isBinaryPublicAsset(file: string): boolean {
  return /\.(?:png|webp|woff2)$/.test(file);
}

// Builds embed these files. Without them (tests and local development from
// source), read the client build output from disk.
function publicDir(): string | undefined {
  return [
    fileURLToPath(new URL("../dist/public", import.meta.url)),
    path.join(
      process.cwd(),
      "node_modules",
      "@sentry",
      "junior-dashboard",
      "dist",
      "public",
    ),
  ].find((dir) => existsSync(dir));
}

/** File under `dist` where the client build names its entry and imports. */
export const DASHBOARD_CLIENT_MANIFEST_FILE = "client-manifest.json";

const publicAssetFilesSchema = z.array(
  z.string().regex(DASHBOARD_PUBLIC_ASSET_NAME),
);

/**
 * The client entry and every file that it imports statically, the
 * stylesheet, and the first-paint fonts.
 */
export const dashboardClientManifestSchema = z.object({
  entry: z.string().regex(DASHBOARD_CLIENT_ENTRY_NAME),
  fonts: publicAssetFilesSchema,
  imports: publicAssetFilesSchema,
  stylesheet: z.string().regex(DASHBOARD_STYLESHEET_NAME),
});

/** The browser files that the dashboard page shell names. */
export type DashboardClientManifest = z.infer<
  typeof dashboardClientManifestSchema
>;

// Without embedded assets, read the build output on each call, so a client
// rebuild never leaves the page on a deleted file.
function findDashboardClientManifest(): DashboardClientManifest | undefined {
  if (dashboardClientManifest) return dashboardClientManifest;
  const dir = publicDir();
  const manifestPath =
    dir && path.join(dir, "..", DASHBOARD_CLIENT_MANIFEST_FILE);
  if (!manifestPath || !existsSync(manifestPath)) return undefined;
  return dashboardClientManifestSchema.parse(
    JSON.parse(readFileSync(manifestPath, "utf8")),
  );
}

/** Read the client manifest. Fails when no client was built. */
export function readDashboardClientManifest(): DashboardClientManifest {
  const manifest = findDashboardClientManifest();
  if (!manifest) throw new Error("Dashboard client bundle was not found");
  return manifest;
}

/**
 * Name a client build by its entry and stylesheet. The stylesheet is built
 * apart from the entry, so a CSS-only change leaves the entry name as it was.
 */
export function dashboardClientBuildName(
  manifest: DashboardClientManifest,
): string {
  return `${manifest.entry} ${manifest.stylesheet}`;
}

/**
 * Name the client build that this server serves, or undefined when no client
 * was built.
 */
export function dashboardClientBuild(): string | undefined {
  const manifest = findDashboardClientManifest();
  return manifest && dashboardClientBuildName(manifest);
}

function readPublicAsset(
  file: string,
): Uint8Array<ArrayBuffer> | string | undefined {
  if (!DASHBOARD_PUBLIC_ASSET_NAME.test(file)) return undefined;
  if (Object.hasOwn(dashboardPublicAssets, file)) {
    const body = dashboardPublicAssets[file]!;
    return isBinaryPublicAsset(file) ? Buffer.from(body, "base64") : body;
  }
  // An embedded build has every file it can serve.
  if (dashboardClientManifest) return undefined;
  const dir = publicDir();
  const assetPath = dir ? path.join(dir, file) : undefined;
  return assetPath && existsSync(assetPath)
    ? readFileSync(assetPath)
    : undefined;
}

/**
 * Serve one content-hashed dashboard browser file. An unknown name gets a 404
 * that no cache keeps, so an older deployment's files still load after a
 * rollback.
 */
export function dashboardPublicAssetResponse(file: string): Response {
  const body = readPublicAsset(file);
  if (body === undefined) {
    return new Response("Not Found", {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }
  return new Response(body, {
    headers: {
      "cache-control": "public, max-age=31536000, immutable",
      "content-type": CONTENT_TYPES[path.extname(file)]!,
      "x-content-type-options": "nosniff",
    },
  });
}
