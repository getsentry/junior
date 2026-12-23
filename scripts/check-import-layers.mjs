import fs from "node:fs";
import path from "node:path";
import { checkCrossings, readImports, SRC } from "./lib/import-closure.mjs";

const BASELINE_PATH = "scripts/import-layers-baseline.json";
const ADVICE =
  "this import breaks the layers in policies/import-layers.md. Move the shared code to a lower layer, or reach the feature through a plugin hook.";

const BASE = "base";
const FEATURES = "features";
const SHARED_SERVICES = "shared services";
const LAYERS = {
  [BASE]: [
    "base-context.ts",
    "chat/coerce.ts",
    "chat/emoji.ts",
    "chat/encryption",
    "chat/identity-email.ts",
    "chat/log-context.ts",
    "chat/log-event-name.ts",
    "chat/logging.ts",
    "chat/pi/gateway-models.ts",
    "chat/reasoning-level.ts",
    "chat/secret-redaction.ts",
    "chat/sentry.ts",
    "chat/state",
    "config",
    "core",
    "db",
    "deployment.ts",
    "env",
    "fan-out.ts",
    "net",
    "questions",
    "queue",
    "records",
    "search",
    "thread-events",
    "time-zone.ts",
    "usage-schema.ts",
    "usage.ts",
    "version.ts",
  ],
  [SHARED_SERVICES]: [
    "chat/attachments",
    "chat/capabilities",
    "chat/code",
    "chat/configuration",
    "chat/credentials",
    "chat/egress",
    "chat/events",
    "chat/files",
    "chat/gateway-providers",
    "chat/identities",
    "chat/images",
    "chat/mcp",
    "chat/object-cards",
    "chat/pi",
    "chat/plugins",
    "chat/queue",
    "chat/runtime",
    "chat/sandbox",
    "chat/slack-format",
    "chat/tool-support",
    "inbox-items",
    "operations",
    "reporting",
    "threads",
  ],
  engine: [
    "chat/agent",
    "chat/agent-dispatch",
    "chat/cache-warming",
    "chat/child-agents",
    "chat/codemode",
    "chat/compaction",
    "chat/events/delivery",
    "chat/guardian",
    "chat/html-pages",
    "chat/plugin-hooks",
    "chat/prompt.ts",
    "chat/system-prompt-table.ts",
    "chat/system-prompt.ts",
    "chat/tool-runtime",
    "chat/tools",
    "delivery",
    "operations/operation.ts",
    "threads/actions",
    "threads/operations",
    "threads/operations.ts",
    "threads/routes.ts",
    "turn-steps",
  ],
  [FEATURES]: [
    "artifacts",
    "automations",
    "chat/bash-waits",
    "chat/catch-up",
    "chat/memory",
    "chat/mentioned-people",
    "chat/notifications",
    "chat/related-threads",
    "chat/sign-in",
    "chat/todos",
    "connections",
    "inbox",
    "people",
    "personal-tokens",
    "spaces",
    "workspaces",
  ],
  edges: [
    "api",
    "api.ts",
    "app",
    "app.ts",
    "artifacts-proxy.ts",
    "build",
    "chat/app",
    "chat/ingress",
    "chat/local",
    "chat/plugins/core-registrations.ts",
    "chat/providers",
    "chat/slack",
    "cli",
    "dashboard-options.ts",
    "dashboard-routes.ts",
    "handlers",
    "instrumentation.ts",
    "mcp-gateway",
    "nitro.ts",
    "reporting.ts",
    "vercel.ts",
    "virtual-module.ts",
    "virtual-modules.d.ts",
  ],
};
const LAYER_ORDER = Object.keys(LAYERS);
// TODO: Remove when shared services, the engine, and features have a context type of their own.
const APP_CONTEXT = "app/context-types.ts";
const LAYERS_WITHOUT_LOOPS = [BASE, SHARED_SERVICES];
const NEVER_IMPORTS_APP_CONTEXT = new Set(["chat/memory"]);

const ENTRIES = Object.entries(LAYERS)
  .flatMap(([layer, entries]) => entries.map((entry) => ({ entry, layer })))
  .sort((a, b) => b.entry.length - a.entry.length);
const LOOSE_FILE = /^(chat\/)?[^/]+$/;

export function findLayer(file) {
  const found = ENTRIES.find(
    ({ entry }) => file === entry || file.startsWith(`${entry}/`),
  );
  if (found) return found;
  return LOOSE_FILE.test(file)
    ? { entry: file, layer: SHARED_SERVICES }
    : undefined;
}

function breaksLayers(file, target) {
  const from = findLayer(file);
  const to = findLayer(target);
  if (!from || !to) return false;
  if (target === APP_CONTEXT) {
    return from.layer === BASE || NEVER_IMPORTS_APP_CONTEXT.has(from.entry);
  }
  if (from.layer === FEATURES && to.layer === FEATURES) {
    return from.entry !== to.entry;
  }
  return LAYER_ORDER.indexOf(to.layer) > LAYER_ORDER.indexOf(from.layer);
}

export function findLayerCrossings(imports) {
  const crossings = new Set();
  for (const [file, targets] of imports) {
    for (const target of targets) {
      if (breaksLayers(file, target)) {
        crossings.add(`${SRC}/${file} -> ${SRC}/${target}`);
      }
    }
  }
  return [...crossings].sort();
}

export function findLayerLoop(imports, layer) {
  const targetsOf = new Map();
  for (const [file, targets] of imports) {
    const from = findLayer(file);
    if (from?.layer !== layer) continue;
    for (const target of targets) {
      const to = findLayer(target);
      if (to?.layer !== layer || to.entry === from.entry) continue;
      const links = targetsOf.get(from.entry) ?? new Map();
      if (!links.has(to.entry)) links.set(to.entry, { file, target });
      targetsOf.set(from.entry, links);
    }
  }
  const done = new Set();
  const visit = (entry, trail) => {
    const start = trail.findIndex((step) => step.entry === entry);
    if (start !== -1) return trail.slice(start);
    if (done.has(entry)) return undefined;
    for (const [next, link] of targetsOf.get(entry) ?? []) {
      const loop = visit(next, [...trail, { entry, link }]);
      if (loop) return loop;
    }
    done.add(entry);
    return undefined;
  };
  for (const entry of targetsOf.keys()) {
    const loop = visit(entry, []);
    if (loop) {
      return loop.map(
        ({ link }) => `${SRC}/${link.file} -> ${SRC}/${link.target}`,
      );
    }
  }
  return [];
}

export function findUnplacedFolders(files) {
  const folders = files
    .filter((file) => !findLayer(file))
    .map((file) => /^(?:chat\/)?[^/]+/.exec(file)[0]);
  return [...new Set(folders)];
}

export async function run({ root, files }) {
  const sources = files
    .filter((file) => file.startsWith(`${SRC}/`))
    .map((file) => path.posix.relative(SRC, file));
  const errors = [
    ...findUnplacedFolders(sources).map(
      (folder) =>
        `${SRC}/${folder}: has no layer. Add it to LAYERS in scripts/check-import-layers.mjs. Something that Junior does, such as To-dos, goes in ${FEATURES}.`,
    ),
    ...ENTRIES.filter(
      ({ entry }) => !fs.existsSync(path.join(root, SRC, entry)),
    ).map(
      ({ entry }) =>
        `${SRC}/${entry}: not found. Update LAYERS in scripts/check-import-layers.mjs.`,
    ),
  ];
  if (errors.length > 0) return errors;
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, BASELINE_PATH), "utf8"),
  );
  const imports = await readImports(root);
  return [
    ...checkCrossings(findLayerCrossings(imports), baseline, {
      advice: ADVICE,
      baselinePath: BASELINE_PATH,
    }),
    ...LAYERS_WITHOUT_LOOPS.flatMap((layer) => {
      const loop = findLayerLoop(imports, layer);
      return loop.length > 0
        ? [
            `${layer}: folders import each other in a loop. Remove one of these imports: move the shared code to the lower folder, or pass a function in.\n  ${loop.join("\n  ")}`,
          ]
        : [];
    }),
  ];
}
