import path from "node:path";
import { defineConfig } from "tsdown";
import core from "../packages/junior/tsdown.config.ts";
import dashboard from "../packages/junior-dashboard/tsdown.server.config.ts";

const root = path.resolve(import.meta.dirname, "..");

export default defineConfig([
  {
    ...core,
    cwd: path.join(root, "packages/junior"),
    dts: false,
    clean: false,
    name: "junior",
  },
  {
    ...dashboard,
    cwd: path.join(root, "packages/junior-dashboard"),
    name: "junior-dashboard",
  },
]);
