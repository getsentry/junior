import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pLimit from "p-limit";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OTHER_STEPS_AT_ONCE = 2;
const GOMEMLIMIT = `${Math.floor(os.totalmem() / 2 / 2 ** 20)}MiB`;

const OXLINT = { dir: ".", script: "lint:oxlint" };
const OXLINT_FILE = /\.[cm]?[jt]sx?$/;
const OXLINT_CONFIG =
  /(?:^|\/)(?:\.oxlintrc\.json|tsconfig[^/]*\.json|package\.json|pnpm-lock\.yaml)$|^(?:tools\/oxlint|packages\/junior-dashboard\/oxlint)\//;
const changedIn =
  (...prefixes) =>
  (file) =>
    prefixes.some((prefix) => file.startsWith(prefix));
const OTHER_STEPS = [
  { dir: ".", command: "node scripts/check.mjs" },
  {
    dir: "packages/junior",
    script: "deps:check",
    when: changedIn("packages/junior/"),
  },
  { dir: ".", script: "ast-grep:lint" },
  {
    dir: ".",
    script: "package:lint",
    when: (file) =>
      /(?:^|\/)package\.json$/.test(file) ||
      file === "scripts/package-lint.mjs",
  },
  ...[
    "tool-annotations:check",
    "tool-descriptions:check",
    "tool-key-casing:check",
    "tool-error-classification:check",
  ].map((script) => ({
    dir: "packages/junior",
    script,
    when: changedIn("packages/"),
  })),
  {
    dir: ".",
    script: "oxlint-rules:check",
    when: changedIn("tools/oxlint/", "packages/junior-dashboard/oxlint/"),
  },
  {
    dir: ".",
    script: "verify-junior:check",
    when: changedIn(".agents/skills/verify-junior/"),
  },
];

function changedFiles() {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  let base;
  try {
    base = git("merge-base", "HEAD", "origin/main").trim();
  } catch {
    return undefined;
  }
  return git("diff", "--name-only", "-z", base).split("\0").filter(Boolean);
}

function oxlintStep(changed) {
  if (!changed || changed.some((file) => OXLINT_CONFIG.test(file))) {
    return OXLINT;
  }
  const files = changed.filter(
    (file) => OXLINT_FILE.test(file) && fs.existsSync(path.join(ROOT, file)),
  );
  if (files.length === 0) return undefined;
  return { ...OXLINT, args: ["--no-error-on-unmatched-pattern", ...files] };
}

function commandOf({ dir, script, command }) {
  if (command) return command;
  const packageJson = JSON.parse(
    fs.readFileSync(path.join(ROOT, dir, "package.json"), "utf8"),
  );
  const text = packageJson.scripts?.[script];
  if (!text) throw new Error(`${dir}/package.json has no "${script}" script`);
  return text;
}

function runStep(step) {
  const cwd = path.join(ROOT, step.dir);
  const name = step.script ?? step.command;
  const started = performance.now();
  return new Promise((resolve) => {
    const output = [];
    const finish = (ok, note) => {
      const seconds = ((performance.now() - started) / 1000).toFixed(1);
      console.log(`${ok ? "PASS" : "FAIL"} ${name} (${seconds}s)`);
      if (!ok) process.stdout.write(Buffer.concat(output));
      if (note) console.log(note);
      resolve(ok);
    };
    const args = ["-c", `${commandOf(step)} "$@"`, "sh", ...(step.args ?? [])];
    const child = spawn("sh", args, {
      cwd,
      env: {
        GOMEMLIMIT,
        ...process.env,
        PATH: [
          path.join(cwd, "node_modules/.bin"),
          path.join(ROOT, "node_modules/.bin"),
          process.env.PATH,
        ].join(path.delimiter),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    child.on("error", (error) => output.push(Buffer.from(`${error}\n`)));
    child.on("close", (code, signal) =>
      finish(code === 0, signal ? `${name} stopped on ${signal}.` : undefined),
    );
  });
}

const scoped = process.argv.includes("--changed");
const changed = scoped ? changedFiles() : undefined;
if (scoped && !changed) {
  console.log("No merge base with origin/main, so every step lints the repo.");
}
const oxlint = oxlintStep(changed);
const otherSteps = OTHER_STEPS.filter(
  (step) => !changed || !step.when || changed.some(step.when),
);
const limit = pLimit(OTHER_STEPS_AT_ONCE);
const results = await Promise.all([
  ...(oxlint ? [runStep(oxlint)] : []),
  ...otherSteps.map((step) => limit(() => runStep(step))),
]);
process.exitCode = results.every(Boolean) ? 0 : 1;
