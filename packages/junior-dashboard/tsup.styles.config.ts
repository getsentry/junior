import { defineConfig } from "tsup";
import { DASHBOARD_ASSETS_PATH } from "./src/public-assets";

export default defineConfig({
  entry: {
    styles: "src/styles.css",
  },
  outDir: "dist/public",
  clean: true,
  minify: true,
  esbuildOptions(options) {
    options.entryNames = "[name]-[hash]";
    options.assetNames = "[name]-[hash]";
    options.publicPath = DASHBOARD_ASSETS_PATH;
    options.loader = { ...options.loader, ".woff2": "file" };
  },
});
