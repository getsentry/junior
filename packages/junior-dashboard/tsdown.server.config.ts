import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { defineConfig, type Rolldown } from "tsdown";
import {
  DASHBOARD_CLIENT_MANIFEST_FILE,
  DASHBOARD_PUBLIC_ASSET_NAME,
  dashboardClientManifestSchema,
  isBinaryPublicAsset,
} from "./src/public-assets";

const packageRoot = import.meta.dirname;
const dashboardAssetsPath = path.join(packageRoot, "src", "assets.ts");
const dashboardColorIconPath = path.join(
  packageRoot,
  "src",
  "assets",
  "junior-avatar.png",
);
const dashboardFaviconPath = path.join(
  packageRoot,
  "src",
  "assets",
  "junior-favicon.png",
);

function readBuiltAsset(
  fileName: string,
  encoding: "base64" | "utf8" = "utf8",
): string {
  const assetPath = path.join(packageRoot, "dist", fileName);
  if (!existsSync(assetPath)) {
    throw new Error(
      `Junior dashboard asset ${fileName} was not built before server bundling`,
    );
  }
  return readFileSync(assetPath, encoding);
}

function readPublicAssets(): Record<string, string> {
  const publicDir = path.join(packageRoot, "dist", "public");
  const files = readdirSync(publicDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(publicDir, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/"),
    );
  for (const file of files) {
    if (!DASHBOARD_PUBLIC_ASSET_NAME.test(file)) {
      throw new Error(
        `Dashboard public asset ${file} has no content hash in its name`,
      );
    }
  }
  return Object.fromEntries(
    files.map((file) => [
      file,
      readBuiltAsset(
        `public/${file}`,
        isBinaryPublicAsset(file) ? "base64" : "utf8",
      ),
    ]),
  );
}

function dashboardAssetsPlugin(): Rolldown.Plugin {
  return {
    name: "junior-dashboard-assets",
    load(id) {
      if (path.resolve(id) !== dashboardAssetsPath) return null;
      const publicAssets = readPublicAssets();
      const clientManifest = dashboardClientManifestSchema.parse(
        JSON.parse(readBuiltAsset(DASHBOARD_CLIENT_MANIFEST_FILE)),
      );
      for (const file of [
        clientManifest.stylesheet,
        ...clientManifest.fonts,
        clientManifest.entry,
        ...clientManifest.imports,
      ]) {
        if (!Object.hasOwn(publicAssets, file)) {
          throw new Error(
            `Dashboard client manifest names ${file}, which is not in dist/public`,
          );
        }
      }
      const colorIconBase64 = readFileSync(dashboardColorIconPath).toString(
        "base64",
      );
      return {
        code: [
          `export const dashboardClientManifest = ${JSON.stringify(clientManifest)};`,
          `export const dashboardPublicAssets = ${JSON.stringify(publicAssets)};`,
          `export const dashboardAvatarHeaderAsset = ${JSON.stringify(colorIconBase64)};`,
          `export const dashboardInstallIconAsset = ${JSON.stringify(colorIconBase64)};`,
          `export const dashboardFaviconAsset = ${JSON.stringify(readFileSync(dashboardFaviconPath).toString("base64"))};`,
        ].join("\n"),
        moduleType: "ts",
      };
    },
  };
}

export default defineConfig({
  entry: {
    app: "src/app.ts",
    index: "src/index.ts",
  },
  format: "esm",
  tsconfig: "tsconfig.build.json",
  dts: false,
  outDir: "dist",
  outExtensions: () => ({ js: ".js" }),
  clean: false,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
  },
  plugins: [dashboardAssetsPlugin()],
  deps: {
    neverBundle: [
      "@sentry/junior",
      "@sentry/junior/api",
      "@sentry/junior/api/schema",
      "@sentry/junior/instrumentation",
      "hono",
    ],
  },
});
