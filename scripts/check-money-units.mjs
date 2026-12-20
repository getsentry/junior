import fs from "node:fs";
import path from "node:path";
import { latestSnapshots } from "./lib/drizzle-snapshots.mjs";

const MONEY_HELPER = "packages/junior/src/db/micro-usd.ts";
const MONEY_WORD =
  /(?:^|_)(?:amounts?|budgets?|cents?|costs?|dollars?|fees?|prices?|savings?|spend|spent|usd)(?:_|$)/;
const MICRO_USD = /_micro_usd$/;
const SNAKE_STRING = /["'`]([a-z0-9]+(?:_[a-z0-9]+)+)["'`]/g;
const MONEY_SCALES = [
  /\b[A-Z0-9_]*PER_(?:USD|DOLLARS?)\b/,
  /\*\s*(?:1e6|1e-6|1_000_000|1000000)(?![\d_])/,
  /(?<![\d_.])(?:1e6|1e-6|1_000_000|1000000)\s*\*/,
];
const EXCLUDED_PACKAGES = new Set([
  "junior-dashboard",
  "junior-evals",
  "junior-testing",
]);
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$|\/(?:__tests__|fixtures?)\//;

export const COLUMN_ALLOWLIST = {};

export const NAME_ALLOWLIST = {
  no_savings: ["packages/junior/src/chat/cache-warming/model.ts"],
  budget_exceeded: ["packages/junior/src/threads/embedding-backfill.ts"],
  jit_above_cost: ["packages/junior/src/cli/upgrade.ts"],
};

export function checkSnapshotColumns(snapshotPath, snapshot) {
  const errors = [];
  for (const table of Object.values(snapshot.tables ?? {})) {
    for (const column of Object.values(table.columns ?? {})) {
      const key = `${table.name}.${column.name}`;
      if (!MONEY_WORD.test(column.name) || COLUMN_ALLOWLIST[key]) continue;
      if (!MICRO_USD.test(column.name) || column.type !== "bigint") {
        errors.push(
          `${snapshotPath}: ${key} is ${column.type}. Store money as a bigint column named *_micro_usd.`,
        );
      }
    }
  }
  return errors;
}

export function checkSource(filePath, text) {
  if (filePath === MONEY_HELPER) return [];
  const errors = [];
  for (const [index, line] of text.split("\n").entries()) {
    const at = `${filePath}:${index + 1}`;
    for (const [, name] of line.matchAll(SNAKE_STRING)) {
      if (
        MONEY_WORD.test(name) &&
        !MICRO_USD.test(name) &&
        !NAME_ALLOWLIST[name]?.includes(filePath)
      ) {
        errors.push(
          `${at}: "${name}" names money. Store it in micro-USD and name it *_micro_usd.`,
        );
      }
    }
    if (MONEY_SCALES.some((scale) => scale.test(line))) {
      errors.push(
        `${at}: money scale outside ${MONEY_HELPER}. Convert USD with its helpers.`,
      );
    }
  }
  return errors;
}

export async function run({ root, files }) {
  const errors = [];
  for (const { packageName, snapshotPath, snapshot } of await latestSnapshots(
    root,
  )) {
    if (EXCLUDED_PACKAGES.has(packageName)) continue;
    errors.push(...checkSnapshotColumns(snapshotPath, snapshot));
  }
  const packages = fs
    .readdirSync(path.join(root, "packages"))
    .filter((name) => !EXCLUDED_PACKAGES.has(name))
    .sort();
  for (const name of packages) {
    const sourceFiles = files.filter(
      (filePath) =>
        filePath.startsWith(`packages/${name}/src/`) &&
        SOURCE_FILE.test(filePath) &&
        !TEST_FILE.test(filePath),
    );
    for (const filePath of sourceFiles) {
      errors.push(
        ...checkSource(
          filePath,
          fs.readFileSync(path.join(root, filePath), "utf8"),
        ),
      );
    }
  }
  return errors;
}
