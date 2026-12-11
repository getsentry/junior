import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const HELP = `Run from the app checkout. Prints one JSON object.
node scripts/self-update.mjs --check [--target VERSION]
node scripts/self-update.mjs --apply --target VERSION`;

const REGISTRY = "https://registry.npmjs.org";
const RELEASE_REPO = "getsentry/junior";
const WORKSPACE_FILE = "pnpm-workspace.yaml";
const SECTIONS = [
  { section: "dependencies", flag: "" },
  { section: "devDependencies", flag: "-D" },
  { section: "optionalDependencies", flag: "-O" },
];
const JUNIOR_PACKAGE = /^@sentry\/junior(?:-.+)?$/;
const STABLE_VERSION = /^\d+\.\d+\.\d+$/;
// A prefilter for the agent, which still reads every release body.
const CONFIG_HINT =
  /\b(?:config|plugins?|nitro|createApp|runtime|credentials|egress|example)\b/i;
const EXPECTED_FILES = new Set([
  "package.json",
  "pnpm-lock.yaml",
  WORKSPACE_FILE,
  "nitro.config.ts",
  "plugins.ts",
  "server.ts",
  "vercel.json",
]);
const CHECKS = [
  ["pnpm", "check"],
  ["pnpm", "typecheck"],
  ["pnpm", "build"],
];
const FROZEN_INSTALL = ["pnpm", "install", "--frozen-lockfile"];

function run([command, ...args]) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 256 * 2 ** 20,
  });
  if (result.error) throw result.error;
  return {
    ok: result.status === 0,
    output: `${result.stdout}${result.stderr}`,
  };
}

function runOrThrow(command) {
  const result = run(command);
  if (!result.ok) {
    throw new Error(`${command.join(" ")} failed: ${result.output}`);
  }
  return result.output;
}

/** List the app's direct Junior dependencies with their section and pin. */
export function juniorPackages(manifest) {
  return SECTIONS.flatMap(({ section }) =>
    Object.entries(manifest[section] ?? {})
      .filter(([name]) => JUNIOR_PACKAGE.test(name))
      .map(([name, version]) => ({ name, section, version })),
  );
}

function compareVersions(a, b) {
  const [left, right] = [a, b].map((v) => v.split(".").map(Number));
  return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

/** Stable versions in `(from, to]`, oldest first. */
export function versionsBetween(versions, from, to) {
  return versions
    .filter((v) => STABLE_VERSION.test(v))
    .filter((v) => compareVersions(v, from) > 0 && compareVersions(v, to) <= 0)
    .sort(compareVersions);
}

/**
 * Pick the release body lines that mark a breaking change by syntax: the
 * `Breaking Changes` section that the release tool writes, a `type!:` title,
 * or a `BREAKING CHANGE` footer. Also pick config-relevant candidate lines.
 */
export function scanReleaseBody(body) {
  const breaking = [];
  const configCandidates = [];
  let breakingLevel = 0;
  for (const line of body.split("\n")) {
    const heading = /^(#+)\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      if (/breaking changes/i.test(heading[2])) breakingLevel = level;
      else if (breakingLevel && level <= breakingLevel) breakingLevel = 0;
      continue;
    }
    if (!/^\s*[-*]\s/.test(line)) continue;
    const item = line.trim();
    if (
      breakingLevel ||
      /\b\w+(?:\([^)]*\))?!:/.test(item) ||
      /BREAKING[ -]CHANGE/.test(item)
    ) {
      breaking.push(item);
    }
    if (CONFIG_HINT.test(item)) configCandidates.push(item);
  }
  return { breaking, config_candidates: configCandidates };
}

/**
 * Add a `minimumReleaseAgeExclude` entry for each package that no exact entry
 * or `*` pattern covers. Returns the new text and the added names.
 */
export function syncReleaseAgeExclude(text, names) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) =>
    /^minimumReleaseAgeExclude:\s*$/.test(l),
  );
  if (start === -1) return { text, added: [] };
  let end = start + 1;
  const entries = [];
  let indent = "  ";
  for (; end < lines.length; end += 1) {
    const item = /^(\s+)-\s+["']?([^"'#]+?)["']?\s*$/.exec(lines[end]);
    if (!item) break;
    indent = item[1];
    entries.push(item[2]);
  }
  if (entries.length === 0) {
    throw new Error("minimumReleaseAgeExclude is not a block list.");
  }
  const patterns = entries.map(
    (entry) =>
      new RegExp(
        `^${entry.replace(/[.+?^${}()|[\]\\/]/g, "\\$&").replace(/\*/g, ".*")}$`,
      ),
  );
  const added = names.filter((name) => !patterns.some((p) => p.test(name)));
  lines.splice(end, 0, ...added.map((name) => `${indent}- "${name}"`));
  return { text: lines.join("\n"), added };
}

async function registryJson(path, accept = "application/json") {
  const response = await fetch(`${REGISTRY}/${path}`, {
    cache: "no-store",
    headers: { accept, "cache-control": "no-cache" },
  });
  if (response.status === 404) return undefined;
  if (!response.ok) {
    throw new Error(`npm registry ${path} returned HTTP ${response.status}`);
  }
  return response.json();
}

async function isPublished(name, version) {
  const meta = await registryJson(`${name.replaceAll("/", "%2f")}/${version}`);
  if (!meta?.dist?.tarball) return false;
  const tarball = await fetch(meta.dist.tarball, { method: "HEAD" });
  if (tarball.status === 401 || tarball.status === 403) {
    throw new Error(`npm tarball ${name}@${version}: HTTP ${tarball.status}`);
  }
  return tarball.ok;
}

async function missingPackages(packages, target) {
  const published = await Promise.all(
    packages.map(({ name }) => isPublished(name, target)),
  );
  return packages.filter((_, i) => !published[i]).map(({ name }) => name);
}

function releaseView(version) {
  const result = run([
    "gh",
    "release",
    "view",
    version,
    "--repo",
    RELEASE_REPO,
    "--json",
    "tagName,name,body,publishedAt,url",
  ]);
  if (!result.ok) {
    if (/release not found/i.test(result.output)) return undefined;
    throw new Error(`gh release view ${version} failed: ${result.output}`);
  }
  const release = JSON.parse(result.output);
  return {
    version,
    name: release.name,
    url: release.url,
    published_at: release.publishedAt,
    body: release.body,
    ...scanReleaseBody(release.body),
  };
}

function readManifest() {
  return JSON.parse(readFileSync("package.json", "utf8"));
}

/** Resolve the target and report what blocks an update to it. */
export async function check(target) {
  const packages = juniorPackages(readManifest());
  const current = packages.find((p) => p.name === "@sentry/junior")?.version;
  if (!current)
    throw new Error("package.json has no @sentry/junior dependency.");
  target ??= (await registryJson("-/package/@sentry%2fjunior/dist-tags"))
    .latest;
  const base = { current, target, packages };
  if (packages.every((p) => p.version === target)) {
    return { status: "up_to_date", ...base };
  }
  const missing = await missingPackages(packages, target);
  if (missing.length > 0) {
    return { status: "waiting", ...base, missing_packages: missing };
  }
  const packument = await registryJson(
    "@sentry%2fjunior",
    "application/vnd.npm.install-v1+json",
  );
  const versions = versionsBetween(
    Object.keys(packument.versions),
    current,
    target,
  );
  const views = versions.map(releaseView);
  const missingReleases = versions.filter((_, i) => !views[i]);
  const releases = views.filter(Boolean);
  return {
    status: missingReleases.length > 0 ? "blocked" : "ready",
    ...base,
    missing_releases: missingReleases,
    target_published_at: releases.find((r) => r.version === target)
      ?.published_at,
    releases,
  };
}

function changedFiles() {
  const status = runOrThrow(["git", "status", "--porcelain"]);
  return status
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(3));
}

function switchToBranch(branch) {
  if (runOrThrow(["git", "branch", "--show-current"]).trim() === branch) return;
  const dirty = runOrThrow([
    "git",
    "status",
    "--porcelain",
    "--",
    "package.json",
    "pnpm-lock.yaml",
    WORKSPACE_FILE,
  ]);
  if (dirty.trim()) {
    throw new Error(`Package files have uncommitted changes:\n${dirty}`);
  }
  // Reuse the branch of an earlier run, even one only on the remote.
  run(["git", "fetch", "origin", branch]);
  if (!run(["git", "switch", branch]).ok) {
    runOrThrow(["git", "switch", "-c", branch]);
  }
}

function tail(output) {
  return output.trim().split("\n").slice(-40).join("\n");
}

/** Move every Junior dependency to `target` on the update branch and verify. */
export async function apply(target) {
  const packages = juniorPackages(readManifest());
  const missing = await missingPackages(packages, target);
  if (missing.length > 0) {
    throw new Error(`Not on npm yet at ${target}: ${missing.join(", ")}`);
  }
  const branch = `build/update-junior-${target}`;
  switchToBranch(branch);

  let excludeAdded = [];
  if (existsSync(WORKSPACE_FILE)) {
    const synced = syncReleaseAgeExclude(
      readFileSync(WORKSPACE_FILE, "utf8"),
      packages.map((p) => p.name),
    );
    if (synced.added.length > 0) {
      writeFileSync(WORKSPACE_FILE, synced.text);
      excludeAdded = synced.added;
    }
  }

  for (const { section, flag } of SECTIONS) {
    const names = packages.filter((p) => p.section === section);
    if (names.length === 0) continue;
    runOrThrow([
      "pnpm",
      "add",
      ...(flag ? [flag] : []),
      "-E",
      ...names.map((p) => `${p.name}@${target}`),
    ]);
  }

  let install = run(FROZEN_INSTALL);
  let lockfileRepaired = false;
  if (!install.ok) {
    runOrThrow(["pnpm", "install", "--lockfile-only"]);
    lockfileRepaired = true;
    install = run(FROZEN_INSTALL);
  }
  const checks = [[FROZEN_INSTALL, install]];
  if (install.ok) {
    for (const command of CHECKS) {
      checks.push([command, run(command)]);
    }
  }

  const files = changedFiles();
  const pins = juniorPackages(readManifest());
  const body = [
    `Update the Junior runtime and plugin packages to ${target} and refresh the pnpm lockfile.`,
    ...(files.includes(WORKSPACE_FILE)
      ? [
          "Add the missing Junior packages to minimumReleaseAgeExclude in pnpm-workspace.yaml.",
        ]
      : []),
  ];
  return {
    branch,
    exclude_added: excludeAdded,
    lockfile_repaired: lockfileRepaired,
    changed_files: files,
    unexpected_files: files.filter((f) => !EXPECTED_FILES.has(f)),
    lockfile_changed: files.includes("pnpm-lock.yaml"),
    off_target: pins.filter((p) => p.version !== target).map((p) => p.name),
    checks: checks.map(([command, result]) => ({
      command: command.join(" "),
      ok: result.ok,
      ...(result.ok ? undefined : { output: tail(result.output) }),
    })),
    commit_message: [
      `build(deps): Update Junior packages to ${target}`,
      body.join(" "),
    ].join("\n\n"),
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      apply: { type: "boolean" },
      check: { type: "boolean" },
      help: { type: "boolean" },
      target: { type: "string" },
    },
  });
  if (values.help || values.check === values.apply) {
    console.log(HELP);
    return;
  }
  if (values.apply && !values.target)
    throw new Error("--apply needs --target.");
  const result = values.check
    ? await check(values.target)
    : await apply(values.target);
  console.log(JSON.stringify(result, null, 2));
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.log(JSON.stringify({ error: error.message }));
    process.exitCode = 1;
  });
}
