// Bundles `mock-server.mjs` and everything that it imports into one file that
// runs with only Node, so a CI job without a pnpm install can start it. Build
// the dashboard first: `pnpm --filter "@sentry/junior-dashboard..." build`.
//
//   node apps/ios/scripts/bundle-mock-server.mjs <out-file>
import { fileURLToPath } from "node:url";
import { build } from "rolldown";

const out = process.argv[2];
if (!out) {
  console.error("usage: bundle-mock-server.mjs <out-file>");
  process.exit(2);
}

await build({
  input: fileURLToPath(new URL("mock-server.mjs", import.meta.url)),
  platform: "node",
  logLevel: "warn",
  output: { file: out, format: "esm", codeSplitting: false },
});
