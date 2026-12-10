import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

/**
 * GitHub waits on each read in a webhook, and bursts, such as one webhook
 * per check suite, repeat them. This check walks what the GitHub webhook
 * route reaches, by name and import, to each GitHub request, as `entry >
 * reader`. Each path must be in `IMMEDIATE` or the shrink-only baseline.
 */

const SRC = "packages/junior-github/src";
const ROUTE = {
  file: `${SRC}/webhooks/handler.ts`,
  name: "createGitHubWebhookRoute",
};
// The plugin passes the route its GitHub readers in this call.
const ROUTE_CALL = {
  file: `${SRC}/plugin.ts`,
  callee: "createGitHubWebhookRoute",
};
// The functions that send a GitHub request. The walk stops at them.
const REQUESTS = new Set(["githubRequest", "githubGraphqlRequest"]);
// Token minting and the request itself, which every read goes through.
const UNWALKED = [
  `${SRC}/credential-support.ts`,
  `${SRC}/webhooks/graphql-request.ts`,
];
const BASELINE_PATH = "scripts/github-webhook-reads-baseline.json";

/** The reads that must happen while GitHub waits, and why. */
export const IMMEDIATE = {
  "args.classifyPullRequestCommits > loadPullRequestCommitPages":
    "A merge: the outcome records who wrote the commits.",
  "args.markFeedbackReviewing > markPullRequestFeedbackReviewing":
    "The feedback reaction, which tells the reviewer that Junior saw it.",
  "loadCheckSuiteFacts > loadCheckSuiteFacts":
    "`checks.failed`: the failing runs of the suite that failed.",
  "requestGitHubReviewersWhenReady > loadPullRequestMergeState":
    "A ready-for-review reviewer request.",
  "requestGitHubReviewersWhenReady > requestPullRequestReviewers":
    "A ready-for-review reviewer request.",
  "syncGitHubPullRequestActions > loadGraphqlRateLimitReset":
    "A merge, a close, or `review_requested`: when a failed sync runs again.",
  "syncGitHubPullRequestActions > loadPullRequestMergeState":
    "A merge, a close, or `review_requested`: the item ends or asks at once.",
  "syncGitHubPullRequestActions > markPullRequestReady":
    "A merge, a close, or `review_requested`: Junior's draft is marked ready.",
  "syncGitHubPullRequestActions > loadRepositoryPermission":
    "A merge, a close, or `review_requested`: the requester's merge access.",
  "syncGitHubPullRequestActions > loadReviewAgainReader":
    "A merge, a close, or `review_requested`: the required checks.",
  "syncGitHubPullRequestActions > requestPullRequestReviewers":
    "A merge, a close, or `review_requested`: the review ask again.",
};

const rule = (id, value) =>
  JSON.stringify({ id, language: "TypeScript", severity: "hint", rule: value });

const RULES = {
  functions: rule("functions", {
    any: [
      { kind: "function_declaration" },
      {
        kind: "variable_declarator",
        has: {
          field: "value",
          any: [{ kind: "arrow_function" }, { kind: "function_expression" }],
        },
      },
    ],
  }),
  identifiers: rule("identifiers", { kind: "identifier" }),
  properties: rule("properties", { kind: "property_identifier" }),
  routeProps: rule("route-props", {
    kind: "pair",
    inside: {
      kind: "object",
      inside: {
        kind: "arguments",
        inside: { pattern: `${ROUTE_CALL.callee}($$$)` },
      },
    },
  }),
};

const execFileAsync = promisify(execFile);

async function scan(root, name, target = SRC) {
  const { stdout } = await execFileAsync(
    "ast-grep",
    ["scan", "--inline-rules", RULES[name], "--json=stream", target],
    { cwd: root, maxBuffer: 256 * 1024 * 1024 },
  );
  return stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .map(({ file, range, text }) => ({
      file: file.split(path.sep).join("/"),
      start: range.byteOffset.start,
      end: range.byteOffset.end,
      text,
    }));
}

/** The name that a function declaration or `const name = () => ...` binds. */
export function functionName(text) {
  return /^(?:async\s+)?(?:function\s*\*?\s*)?([A-Za-z_$][\w$]*)/.exec(
    text,
  )?.[1];
}

/** The local names that a file imports from other files of the package. */
export function relativeImports(file, source) {
  const imports = new Map();
  const pattern = /import\s+(?:type\s+)?\{([^}]*)\}\s+from\s+"(\.[^"]+)"/g;
  for (const [, names, specifier] of source.matchAll(pattern)) {
    const target = path.posix.normalize(
      path.posix.join(
        path.posix.dirname(file),
        specifier.replace(/\.js$/, ".ts"),
      ),
    );
    for (const part of names.split(",")) {
      const [imported, local] = part
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/);
      if (imported)
        imports.set((local ?? imported).trim(), {
          file: target,
          name: imported.trim(),
        });
    }
  }
  return imports;
}

/**
 * Return each `entry > reader` path from the route, sorted. A function
 * references every identifier inside it, so its callbacks count as called.
 * A name resolves in its file or through its import, and `args.<name>` to
 * the reader that the plugin passes the route.
 */
export function findWebhookReads({
  functions,
  identifiers,
  properties,
  imports,
  routeProps,
}) {
  const named = functions.filter((fn) => fn.name);
  const inRange = (items, fn) =>
    items.filter(
      (item) =>
        item.file === fn.file && item.start >= fn.start && item.start < fn.end,
    );
  const resolve = (file, name) => {
    const local = named.filter((fn) => fn.file === file && fn.name === name);
    if (local.length > 0) return local;
    const imported = imports.get(file)?.get(name);
    return imported
      ? named.filter(
          (fn) => fn.file === imported.file && fn.name === imported.name,
        )
      : [];
  };
  const outermost = (file, offset) =>
    named
      .filter((fn) => fn.file === file && fn.start <= offset && offset < fn.end)
      .sort((a, b) => a.start - b.start)[0]?.name;
  const id = (fn) => `${fn.file}:${fn.name}:${fn.start}`;
  // The functions and route readers that one function references.
  const edges = (fn) => [
    ...inRange(identifiers, fn).flatMap((ref) =>
      REQUESTS.has(ref.text)
        ? [{ read: outermost(ref.file, ref.start) }]
        : resolve(ref.file, ref.text)
            .filter((target) => !UNWALKED.includes(target.file))
            // The walk of a function covers the functions inside it.
            .filter(
              (target) =>
                !(
                  target.file === fn.file &&
                  target.start >= fn.start &&
                  target.end <= fn.end
                ),
            )
            .map((target) => ({ fn: target, entry: target.name })),
    ),
    ...inRange(properties, fn).flatMap((ref) =>
      fn.file !== ROUTE_CALL.file && routeProps.has(ref.text)
        ? [{ fn: routeProps.get(ref.text), entry: `args.${ref.text}` }]
        : [],
    ),
  ];
  const route = named.find(
    (fn) => fn.file === ROUTE.file && fn.name === ROUTE.name,
  );
  if (!route) throw new Error(`${ROUTE.file} has no ${ROUTE.name}`);
  const reads = new Set();
  for (const first of edges(route)) {
    if (first.read) {
      reads.add(`${ROUTE.name} > ${first.read}`);
      continue;
    }
    const seen = new Set();
    const queue = [first.fn];
    while (queue.length > 0) {
      const fn = queue.pop();
      if (seen.has(id(fn))) continue;
      seen.add(id(fn));
      for (const next of edges(fn)) {
        if (next.read) reads.add(`${first.entry} > ${next.read}`);
        else queue.push(next.fn);
      }
    }
  }
  return [...reads].sort();
}

/** Compare the reads to the immediate reads and the baseline. */
export function checkReads(reads, immediate, baseline) {
  const found = new Set(reads);
  const known = new Set([...Object.keys(immediate), ...baseline]);
  return [
    ...reads
      .filter((read) => !known.has(read))
      .map(
        (read) =>
          `${read}: the GitHub webhook reads GitHub while GitHub waits. Read it in a windowed task (\`packages/junior-github/src/task-windows.ts\`), so a burst of webhooks reads once. Only an event that must act at once reads inline: add it to IMMEDIATE in scripts/check-github-webhook-reads.mjs with the reason. Do not add entries to ${BASELINE_PATH}.`,
      ),
    ...[...known]
      .filter((read) => !found.has(read))
      .map(
        (read) =>
          `${read}: no longer found. Remove the entry from IMMEDIATE or ${BASELINE_PATH}.`,
      ),
  ];
}

/** Read the package's functions and references, and walk from the route. */
export async function readWebhookReads(root) {
  const [functions, identifiers, properties, pairs] = await Promise.all([
    scan(root, "functions"),
    scan(root, "identifiers"),
    scan(root, "properties"),
    scan(root, "routeProps", ROUTE_CALL.file),
  ]);
  const files = new Set(functions.map((fn) => fn.file));
  const imports = new Map(
    [...files].map((file) => [
      file,
      relativeImports(file, fs.readFileSync(path.join(root, file), "utf8")),
    ]),
  );
  const routeProps = new Map(
    pairs.map((pair) => [
      /^([A-Za-z_$][\w$]*)/.exec(pair.text)?.[1],
      { ...pair, name: `args.${/^([A-Za-z_$][\w$]*)/.exec(pair.text)?.[1]}` },
    ]),
  );
  return findWebhookReads({
    functions: functions.map((fn) => ({ ...fn, name: functionName(fn.text) })),
    identifiers,
    imports,
    properties,
    routeProps,
  });
}

/** Check the GitHub reads that the GitHub webhook route makes inline. */
export async function run({ root }) {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, BASELINE_PATH), "utf8"),
  );
  return checkReads(await readWebhookReads(root), IMMEDIATE, baseline);
}
