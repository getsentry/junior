import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
  },
  tsconfig: "tsconfig.build.json",
  dts: {
    emitDtsOnly: true,
  },
  outDir: "dist",
  outExtensions: () => ({
    js: ".js",
    dts: ".d.ts",
  }),
  clean: false,
});
