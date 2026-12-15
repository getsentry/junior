// The artifact tools in a real Turn. The Sandbox is a temp directory, its
// checkout pushes to a bare repository there through `insteadOf`, and
// `pnpm build:publish` is a package script that writes two files.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { vi } from "vitest";
import type { AgentPrompt, AgentStep } from "./ai-gateway";
import { createEngineFixture } from "./engine";

export const THREAD_TS = "1712345.000200";
export const CHECKOUT = "/vercel/sandbox/repos/junior-artifacts";
export const REPOSITORY = "https://git.example.com/acme/artifacts";
// The scp form of REPOSITORY, in other case, which still matches it.
export const ORIGIN = "git@git.example.com:Acme/Artifacts.git";
/** The engine fixture's web viewer. */
export const VIEWER = "alice@example.com";

type Args = Record<string, unknown>;

/** A step that calls a tool, with arguments that can read the request. */
export function call(
  name: string,
  args: Args | ((prompt: AgentPrompt) => Args),
) {
  return {
    text: "",
    toolCalls: [{ name, arguments: args }],
  } satisfies AgentStep;
}

/** A step that calls a catalog tool through `executeTool`. */
export function catalogCall(name: string, args: () => Args): AgentStep {
  return call("executeTool", () => ({ tool_name: name, arguments: args() }));
}

/** The value that the newest tool result returned, as JSON. */
export function lastResult(prompt: AgentPrompt): Record<string, unknown> {
  const content = prompt.messages.at(-1)?.content;
  const block = Array.isArray(content)
    ? content.find((part) => part["type"] === "tool_result")
    : undefined;
  return JSON.parse(String(block?.["content"]));
}

/** Tool results that the model read after the first step, in order. */
export function toolResults(prompts: readonly AgentPrompt[]): unknown[] {
  return prompts.slice(1).flatMap((prompt) => {
    const content = prompt.messages.at(-1)?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((block) =>
      block["type"] === "tool_result" ? [block["content"]] : [],
    );
  });
}

// A dev server that answers only with the preview's secret, like
// junior-artifacts' `pnpm dev:preview`, and stops itself if a test fails.
// It also needs the dashboard origin that its comment script talks to.
const DEV_SERVER = [
  "const http = require('node:http');",
  "http.createServer((req, res) => {",
  "  const ok = req.headers['x-junior-preview-secret'] === process.env.JUNIOR_PREVIEW_SECRET",
  "    && process.env.JUNIOR_DASHBOARD_ORIGIN === 'https://junior.example.com';",
  "  res.statusCode = ok ? 200 : 403;",
  "  res.end(process.env.JUNIOR_PREVIEW_HOST);",
  "}).listen(5173, '127.0.0.1');",
  "setTimeout(() => process.exit(0), 30000).unref();",
].join("\n");

// `pnpm new <slug> --title ... --owner ...`, like junior-artifacts'.
const NEW_SCRIPT = [
  "const fs = require('node:fs');",
  "const [slug, ...rest] = process.argv.slice(2);",
  "const flag = (name) => rest[rest.indexOf(`--${name}`) + 1];",
  "fs.mkdirSync(`artifacts/${slug}`, { recursive: true });",
  "fs.writeFileSync(`artifacts/${slug}/index.html`, `<title>${flag('title')}</title>`);",
  "fs.writeFileSync(`artifacts/${slug}/owner.txt`, flag('owner'));",
].join("\n");

// `pnpm build:draft --outDir <dir> --emptyOutDir`, like junior-artifacts':
// the page with the comment script's dashboard origin, and a vendor chunk
// that no edit changes.
const BUILD_DRAFT_SCRIPT = [
  "const fs = require('node:fs');",
  "const out = process.argv[process.argv.indexOf('--outDir') + 1];",
  "const [slug] = fs.readdirSync('artifacts');",
  "fs.mkdirSync(`${out}/assets`, { recursive: true });",
  "const page = fs.readFileSync(`artifacts/${slug}/index.html`, 'utf8');",
  'fs.writeFileSync(`${out}/index.html`, `${page}<script data-dashboard="${process.env.JUNIOR_DASHBOARD_ORIGIN}"></script>`);',
  "fs.writeFileSync(`${out}/assets/vendor-1a2b.js`, 'react()');",
].join("\n");

/**
 * A clone of the artifacts repository on main. Origin is a bare repository
 * in the Sandbox, and the package scripts stand in for junior-artifacts'.
 * `pnpm check:publish` fails while the checkout has a FAIL file.
 */
export function checkoutScript(
  origin = ORIGIN,
  bare = "/vercel/sandbox/origin.git",
): string {
  const build =
    "mkdir -p dist/assets && cp artifacts/*/index.html dist/ && echo 'run()' > dist/assets/index-1a2b.js";
  return [
    "set -e",
    `git init -q --bare -b main ${bare}`,
    `git init -q -b main ${CHECKOUT}`,
    `cd ${CHECKOUT}`,
    "git config user.email ada@example.com && git config user.name Ada",
    "cat > package.json <<'JSON'",
    JSON.stringify({
      private: true,
      scripts: {
        "build:draft": "node build-draft.cjs",
        "build:publish": build,
        "check:publish": "echo checking && test ! -e FAIL",
        "dev:preview": "node dev-server.cjs",
        new: "node new.cjs",
      },
    }),
    "JSON",
    "cat > dev-server.cjs <<'JS'",
    DEV_SERVER,
    "JS",
    "cat > new.cjs <<'JS'",
    NEW_SCRIPT,
    "JS",
    "cat > build-draft.cjs <<'JS'",
    BUILD_DRAFT_SCRIPT,
    "JS",
    "printf 'dist\\nnode_modules\\n' > .gitignore",
    "pnpm install --silent",
    "git add -A && git commit -qm framework",
    `git remote add origin ${origin}`,
    // A variable, so the sandbox path in the config key maps too.
    `bare=${bare}`,
    `git config "url.$bare.insteadOf" ${origin}`,
    "git push -q origin main",
    "git remote set-head origin main",
  ].join("\n");
}

/** A bash step that changes the artifact's page without committing. */
export function editPage(slug: () => string, title: string) {
  return call("bash", () => ({
    command: `cd ${CHECKOUT} && echo '<title>${title}</title>' > artifacts/${slug()}/index.html`,
  }));
}

/** A bash step that stops the dev server that a tool started. */
export const stopDevServer = call("bash", () => ({
  command: 'read -r pid < /tmp/jr/artifact-preview.pid && kill -- "-$pid"',
}));

// Like the GitHub plugin, a plugin gives the git identity to commands run
// for the Actor. A fresh clone has none of its own.
export const identity = defineJuniorPlugin({
  manifest: {
    name: "identity",
    displayName: "Identity",
    description: "Git identity for commands",
  },
  hooks: {
    commandEnv({ env }) {
      for (const role of ["AUTHOR", "COMMITTER"]) {
        env.set(`GIT_${role}_NAME`, "Hook Bot");
        env.set(`GIT_${role}_EMAIL`, "hook@example.com");
      }
    },
  },
});

export const createCall = catalogCall("createArtifact", () => ({
  name: "Ingest latency!",
  title: "Ingest latency",
  description: "How long ingest takes.",
  path: CHECKOUT,
}));

/**
 * An engine fixture with the artifact tools configured. Callers unstub the
 * env after each test.
 */
export async function createArtifactFixture(
  plugins?: Parameters<typeof createEngineFixture>[0]["plugins"],
) {
  vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.com");
  vi.stubEnv("JUNIOR_ARTIFACTS_DOMAIN", "artifacts.test");
  vi.stubEnv("JUNIOR_ARTIFACTS_REPOSITORY", REPOSITORY);
  return await createEngineFixture({
    engine: "core",
    ...(plugins ? { plugins } : undefined),
  });
}
