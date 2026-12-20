import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { defineConfig, type Rolldown } from "tsdown";
import {
  DASHBOARD_ASSETS_PATH,
  DASHBOARD_CLIENT_MANIFEST_FILE,
  DASHBOARD_STYLESHEET_NAME,
  type DashboardClientManifest,
} from "./src/public-assets";

const publicDir = "dist/public";

const FIRST_PAINT_FONT =
  /^(?:inter|outfit)-latin-wght-normal-[A-Z0-9]{8}\.woff2$/;

function imageAssetPlugin(): Rolldown.Plugin {
  return {
    name: "junior-dashboard-image-assets",
    load(id) {
      if (!/\.(?:png|webp)$/.test(id)) return null;
      const referenceId = this.emitFile({
        type: "asset",
        name: path.basename(id),
        source: readFileSync(id),
      });
      return `export default import.meta.ROLLUP_FILE_URL_${referenceId};`;
    },
    resolveFileUrl({ fileName }) {
      return JSON.stringify(`${DASHBOARD_ASSETS_PATH}/${fileName}`);
    },
  };
}

const EDITOR_CHUNK_URL = "__junior_composer_editor_chunk_url__";

function editorChunkUrlPlugin(): Rolldown.Plugin {
  const urlModule = path.resolve(
    "src/client/threads/composer-editor/editorChunkUrl.ts",
  );
  const editorModule = path.resolve(
    "src/client/threads/composer-editor/ComposerEditor.tsx",
  );
  return {
    name: "junior-dashboard-editor-chunk-url",
    load(id) {
      if (id !== urlModule) return null;
      return `export default ${JSON.stringify(EDITOR_CHUNK_URL)};`;
    },
    renderChunk(code, _chunk, _options, meta) {
      if (!code.includes(EDITOR_CHUNK_URL)) return null;
      const editor = Object.values(meta.chunks).find(
        (chunk) => chunk.facadeModuleId === editorModule,
      );
      if (!editor) throw new Error("The build has no composer editor chunk.");
      return code.replaceAll(
        EDITOR_CHUNK_URL,
        `${DASHBOARD_ASSETS_PATH}/${editor.fileName}`,
      );
    },
  };
}

function clientManifestPlugin(): Rolldown.Plugin {
  return {
    name: "junior-dashboard-client-manifest",
    writeBundle(_options, bundle) {
      const entry = Object.values(bundle).find(
        (output) => output.type === "chunk" && output.isEntry,
      )?.fileName;
      if (!entry) throw new Error("Dashboard entry was not built");
      const imports = new Set<string>();
      const pending = [entry];
      for (let file = pending.pop(); file; file = pending.pop()) {
        const output = bundle[file];
        for (const item of output?.type === "chunk" ? output.imports : []) {
          if (imports.has(item)) continue;
          imports.add(item);
          pending.push(item);
        }
      }
      const files = readdirSync(publicDir);
      const stylesheet = files.find((file) =>
        DASHBOARD_STYLESHEET_NAME.test(file),
      );
      if (!stylesheet) {
        throw new Error("Dashboard stylesheet was not built");
      }
      const manifest: DashboardClientManifest = {
        entry,
        fonts: files.filter((file) => FIRST_PAINT_FONT.test(file)).sort(),
        imports: [...imports].sort(),
        stylesheet,
      };
      mkdirSync("dist", { recursive: true });
      writeFileSync(
        path.join("dist", DASHBOARD_CLIENT_MANIFEST_FILE),
        JSON.stringify(manifest),
      );
    },
  };
}

const WORKSPACE_PACKAGE = /[\\/]@sentry[\\/]junior[\\/]/;

export default defineConfig({
  entry: {
    dashboard: "src/dashboard.ts",
  },
  format: "esm",
  platform: "browser",
  tsconfig: "tsconfig.build.json",
  dts: false,
  outDir: publicDir,
  clean: false,
  minify: true,
  deps: { alwaysBundle: [/.*/], onlyBundle: false },
  failOnWarn: true,
  suppressWarnings: /module level directive "use client"/,
  alias: {
    "@sentry/junior-plugin-api": createRequire(import.meta.url).resolve(
      "@sentry/junior-plugin-api",
    ),
  },
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __SENTRY_DEBUG__: "false",
  },
  outputOptions: {
    codeSplitting: {
      groups: [
        {
          name: "vendor-react",
          test: /node_modules[\\/](?:react|react-dom|react-router|scheduler)[\\/]/,
          tags: ["$initial"],
          priority: 2,
        },
        {
          name: "vendor-sentry",
          test: /node_modules[\\/]@sentry[\\/](?!junior)/,
          tags: ["$initial"],
          priority: 2,
        },
        {
          name: "vendor-icons",
          test: /node_modules[\\/]lucide-react[\\/]/,
          tags: ["$initial"],
          priority: 2,
        },
        {
          name: "vendor-ui",
          test: /node_modules[\\/]@base-ui[\\/]/,
          tags: ["$initial"],
          priority: 2,
        },
        {
          name: "vendor",
          test: (id) =>
            /node_modules[\\/]/.test(id) && !WORKSPACE_PACKAGE.test(id),
          tags: ["$initial"],
          priority: 1,
        },
        {
          name: "junior",
          test: WORKSPACE_PACKAGE,
          tags: ["$initial"],
          priority: 0,
        },
      ],
    },
    entryFileNames: "[name]-[hash:8].js",
    chunkFileNames: "chunks/[name]-[hash:8].js",
    assetFileNames: "[name]-[hash:8][extname]",
    hashCharacters: "base36",
  },
  plugins: [imageAssetPlugin(), editorChunkUrlPlugin(), clientManifestPlugin()],
});
