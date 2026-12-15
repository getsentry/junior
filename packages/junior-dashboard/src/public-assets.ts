import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as z from "zod";
import { dashboardClientManifest, dashboardPublicAssets } from "./assets";

export const DASHBOARD_ASSETS_PATH = "/_junior/dashboard/assets";

export const DASHBOARD_PUBLIC_ASSET_NAME =
  /^(?:chunks\/)?[A-Za-z0-9_-]+-[A-Za-z0-9]{8}\.(?:css|js|png|webp|woff2)$/;

export const DASHBOARD_STYLESHEET_NAME = /^styles-[A-Z0-9]{8}\.css$/;

export const DASHBOARD_CLIENT_ENTRY_NAME = /^dashboard-[A-Za-z0-9]{8}\.js$/;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".png": "image/png",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

export function isBinaryPublicAsset(file: string): boolean {
  return /\.(?:png|webp|woff2)$/.test(file);
}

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

export const DASHBOARD_CLIENT_MANIFEST_FILE = "client-manifest.json";

const publicAssetFilesSchema = z.array(
  z.string().regex(DASHBOARD_PUBLIC_ASSET_NAME),
);

export const dashboardClientManifestSchema = z.object({
  entry: z.string().regex(DASHBOARD_CLIENT_ENTRY_NAME),
  fonts: publicAssetFilesSchema,
  imports: publicAssetFilesSchema,
  stylesheet: z.string().regex(DASHBOARD_STYLESHEET_NAME),
});

export type DashboardClientManifest = z.infer<
  typeof dashboardClientManifestSchema
>;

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

export function readDashboardClientManifest(): DashboardClientManifest {
  const manifest = findDashboardClientManifest();
  if (!manifest) throw new Error("Dashboard client bundle was not found");
  return manifest;
}

export function dashboardClientBuildName(
  manifest: DashboardClientManifest,
): string {
  return `${manifest.entry} ${manifest.stylesheet}`;
}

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
  if (dashboardClientManifest) return undefined;
  const dir = publicDir();
  const assetPath = dir ? path.join(dir, file) : undefined;
  return assetPath && existsSync(assetPath)
    ? readFileSync(assetPath)
    : undefined;
}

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
