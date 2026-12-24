import fs from "node:fs";
import path from "node:path";
import {
  checkCrossings,
  findCrossings,
  readImports,
  SRC,
} from "./lib/import-closure.mjs";

const BASELINE_PATH = "scripts/mcp-gateway-import-closure-baseline.json";
const ADVICE =
  "code that the MCP gateway loads imports Junior's harness. Move what the gateway needs out of the harness, or pass it in. For types alone, write `import type`: `import { type X }` still loads the file.";
const STARTS = [
  "api/oauth/route.ts",
  "connections/accounts.ts",
  "connections/mcp-sign-in.ts",
  "handlers/mcp-oauth-client-metadata.ts",
  "handlers/oauth-gateway.ts",
  "mcp-gateway/route.ts",
];
const HARNESS = [
  "automations",
  "chat/agent",
  "chat/agent-dispatch",
  "chat/attachments",
  "chat/bash-waits",
  "chat/child-agents",
  "chat/compaction",
  "chat/egress",
  "chat/guardian",
  "chat/ingress",
  "chat/memory",
  "chat/notifications",
  "chat/pi",
  "chat/plugin-hooks",
  "chat/plugins/core-registrations.ts",
  "chat/providers",
  "chat/related-threads",
  "chat/runtime",
  "chat/sandbox",
  "chat/slack",
  "chat/todos",
  "chat/tool-runtime",
  "chat/tool-support",
  "core",
  "delivery",
  "inbox",
  "spaces",
  "thread-events",
  "threads",
  "turn-steps",
  "workspaces",
];

export function findGatewayCrossings(imports) {
  const inHarness = (file) =>
    HARNESS.some((entry) => file === entry || file.startsWith(`${entry}/`));
  return findCrossings(imports, {
    starts: STARTS,
    follows: (target) => !inHarness(target),
  });
}

export async function run({ root }) {
  const missing = [...STARTS, ...HARNESS].filter(
    (entry) => !fs.existsSync(path.join(root, SRC, entry)),
  );
  if (missing.length > 0) {
    return missing.map(
      (entry) =>
        `${SRC}/${entry}: not found. Update the path in scripts/check-mcp-gateway-import-closure.mjs.`,
    );
  }
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, BASELINE_PATH), "utf8"),
  );
  const imports = await readImports(root, { skipTypeOnly: true });
  return checkCrossings(findGatewayCrossings(imports), baseline, {
    advice: ADVICE,
    baselinePath: BASELINE_PATH,
  });
}
