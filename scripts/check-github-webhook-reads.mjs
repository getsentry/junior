import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const SRC = "packages/junior-github/src";
const ROUTE = {
  file: `${SRC}/webhooks/handler.ts`,
  name: "createGitHubWebhookRoute",
};
const ROUTE_CALL = {
  file: `${SRC}/plugin.ts`,
  callee: "createGitHubWebhookRoute",
};
const REQUESTS = new Set(["githubRequest", "githubGraphqlRequest"]);
const UNWALKED = [
  `${SRC}/credential-support.ts`,
  `${SRC}/webhooks/graphql-request.ts`,
];
const BASELINE_PATH = "scripts/github-webhook-reads-baseline.json";

export const IMMEDIATE = {
  "args.classifyPullRequestCommits > loadPullRequestCommitPages":
    "A merge: the outcome records who wrote the commits.",
  "args.loadVerifiedEmails > readVerifiedEmails":
    "The author's verified email, which decides if a comment or a review starts work and gets the feedback reaction. One read for each author in an hour, and only for a watched Event.",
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

export function functionName(text) {
  return /^(?:async\s+)?(?:function\s*\*?\s*)?([A-Za-z_$][\w$]*)/.exec(
    text,
  )?.[1];
}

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
  const edges = (fn) => [
    ...inRange(identifiers, fn).flatMap((ref) =>
      REQUESTS.has(ref.text)
        ? [{ read: outermost(ref.file, ref.start) }]
        : resolve(ref.file, ref.text)
            .filter((target) => !UNWALKED.includes(target.file))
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

export async function run({ root }) {
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, BASELINE_PATH), "utf8"),
  );
  return checkReads(await readWebhookReads(root), IMMEDIATE, baseline);
}
