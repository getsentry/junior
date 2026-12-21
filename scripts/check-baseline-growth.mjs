import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAllDocuments } from "yaml";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const BASE_BRANCH = "origin/main";

const BASELINE_PATTERNS = [
  "scripts/*-baseline.{json,txt}",
  "scripts/*-exceptions.mjs",
  "packages/*/scripts/*-baseline.{json,txt}",
  "packages/*/scripts/*-exceptions.mjs",
  "ast-grep/rules/*-baseline.yml",
];
const GROWABLE = new Set([
  "packages/junior/scripts/tool-error-classification-baseline.txt",
  "scripts/dashboard-bundle-size-baseline.json",
  "scripts/inbox-item-fields-baseline.json",
  "scripts/prompt-tokens-baseline.json",
]);

export function baselineEntries(value) {
  const entries = new Map();
  const add = (key, count) =>
    entries.set(key.join("\t"), (entries.get(key.join("\t")) ?? 0) + count);
  add([""], 0);
  if (Array.isArray(value)) {
    for (const item of value) add([item], 1);
    return entries;
  }
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "number") add([key], item);
    else if (typeof item === "string") add([key], 1);
    else {
      for (const [nested, count] of baselineEntries(item)) {
        const [filePath, ...detail] = nested.split("\t");
        add([filePath, key, ...detail], count);
      }
    }
  }
  return entries;
}

export async function parseBaseline(filePath, source) {
  if (filePath.endsWith(".json")) return baselineEntries(JSON.parse(source));
  if (filePath.endsWith(".yml")) {
    return baselineEntries(
      Object.fromEntries(
        parseAllDocuments(source)
          .map((document) => document.toJS())
          .map((rule) => [
            rule.id,
            rule.metadata?.baseline ?? rule.ignores ?? [],
          ]),
      ),
    );
  }
  if (filePath.endsWith(".mjs")) {
    const module = await import(
      `data:text/javascript,${encodeURIComponent(source)}`
    );
    const [value] = Object.values(module);
    return baselineEntries(value);
  }
  return baselineEntries(
    source
      .split("\n")
      .filter((line) => line.trim() && !line.startsWith("#"))
      .map((line) => line.replaceAll("\t", " ")),
  );
}

const ruleOf = (key) => key.split("\t")[1] ?? "";

function totalsByRule(entries) {
  const totals = new Map();
  for (const [key, count] of entries) {
    totals.set(ruleOf(key), (totals.get(ruleOf(key)) ?? 0) + count);
  }
  return totals;
}

export function findGrowth(baseEntries, headEntries) {
  const baseTotals = totalsByRule(baseEntries);
  const growth = [];
  for (const [rule, count] of totalsByRule(headEntries)) {
    const allowed = baseTotals.get(rule);
    if (allowed === undefined || count <= allowed) continue;
    const entries = [...headEntries]
      .filter(
        ([key, entryCount]) =>
          ruleOf(key) === rule && entryCount > (baseEntries.get(key) ?? 0),
      )
      .map(([key]) => key.split("\t")[0]);
    growth.push({ rule, allowed, count, entries });
  }
  return growth;
}

function git(args, options = {}) {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
}

function mergeBase() {
  try {
    return git(["merge-base", "HEAD", BASE_BRANCH]).trim();
  } catch (error) {
    throw new Error(
      `baseline-growth check needs ${BASE_BRANCH}. Run \`git fetch origin main\`.`,
      { cause: error },
    );
  }
}

function readAtBase(base, filePath) {
  try {
    return git(["show", `${base}:${filePath}`], { stdio: "pipe" });
  } catch {
    return undefined;
  }
}

export async function run() {
  const base = mergeBase();
  const errors = [];
  const baselines = fs
    .globSync(BASELINE_PATTERNS, { cwd: REPO_ROOT })
    .filter((filePath) => !GROWABLE.has(filePath));
  for (const filePath of baselines) {
    const headPath = path.join(REPO_ROOT, filePath);
    const baseSource = readAtBase(base, filePath);
    if (baseSource === undefined) continue;
    const growth = findGrowth(
      await parseBaseline(filePath, baseSource),
      await parseBaseline(filePath, fs.readFileSync(headPath, "utf8")),
    );
    for (const { rule, allowed, count, entries } of growth) {
      errors.push(
        `${filePath}${rule ? ` (${rule})` : ""}: ${allowed} -> ${count}, from ${entries.join(", ")}`,
      );
    }
  }
  if (errors.length === 0) return [];
  return [
    `These baselines allow more violations than on ${BASE_BRANCH}:`,
    ...errors,
    "Revert the baseline entry and fix the code that the owning check reports. A baseline may only shrink.",
  ];
}
