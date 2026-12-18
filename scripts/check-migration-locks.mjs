import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { loadModule, parse, parsePlPgSQL } from "libpg-query";

const BASELINE_PATH = "scripts/migration-locks-baseline.json";
const BOUNDED_BACKFILL_MARKER = "-- junior:bounded-backfill:";
const BUILD_TOO_LARGE_TABLES = new Set(["junior_thread_events"]);
const LAST_SHIPPED_TOO_LARGE_BACKFILL =
  "20261217020302_thread_event_thread_keys";
const RULES = {
  "unbounded-backfill": `UPDATE or DELETE on an existing table locks every row it changes until the migration commits, and app writes to those rows wait. Keep it to a small or idle set of rows, and say why on the line before it: "${BOUNDED_BACKFILL_MARKER} <reason>".`,
  "backfill-too-large":
    "Migrations run in the deploy build, and an UPDATE or DELETE on this table can outlast it. Read old rows with a legacy* reader instead.",
  "ddl-in-do-block":
    "Squawk cannot check SQL inside a DO block. Put the statement at the top level of the migration.",
};
const DROPS_BASELINE_PATH = "scripts/migration-drops-baseline.json";
const DROP_RULES = new Set([
  "ban-drop-column",
  "ban-drop-constraint",
  "ban-drop-function",
  "ban-drop-not-null",
  "ban-drop-table",
  "renaming-column",
  "renaming-object",
  "renaming-table",
]);
const SQUAWK_IGNORE = /--\s*squawk-ignore(?:-file)?\s+(.*)$/;
const DO_BLOCK_STATEMENTS = new Set([
  "SelectStmt",
  "InsertStmt",
  "UpdateStmt",
  "DeleteStmt",
]);

const loaded = loadModule();

function lineAt(bytes, offset) {
  let line = 1;
  for (let index = 0; index < offset; index += 1) {
    if (bytes[index] === 0x0a) {
      line += 1;
    }
  }
  return line;
}

function collectExecSql(node, found) {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectExecSql(item, found);
    }
    return;
  }
  if (node === null || typeof node !== "object") {
    return;
  }
  const execSql = node.PLpgSQL_stmt_execsql;
  if (execSql !== undefined) {
    found.push({
      query: execSql.sqlstmt.PLpgSQL_expr.query,
      lineno: execSql.lineno,
    });
  }
  for (const value of Object.values(node)) {
    collectExecSql(value, found);
  }
}

async function parsedStatements(sql) {
  await loaded;
  const bytes = Buffer.from(sql);
  const statements = [];
  for (const raw of (await parse(sql)).stmts) {
    const start = raw.stmt_location ?? 0;
    const line = lineAt(bytes, start);
    if (raw.stmt.DoStmt === undefined) {
      statements.push({ node: raw.stmt, line, inDoBlock: false });
      continue;
    }
    const end = raw.stmt_len ? start + raw.stmt_len : bytes.length;
    const text = bytes.subarray(start, end).toString();
    const bodyLine =
      line + text.slice(0, text.search(/\$\w*\$|'/)).split("\n").length - 1;
    const embedded = [];
    collectExecSql(await parsePlPgSQL(`${text};`), embedded);
    for (const { query, lineno } of embedded) {
      for (const inner of (await parse(query)).stmts) {
        statements.push({
          node: inner.stmt,
          line: bodyLine + lineno - 1,
          inDoBlock: true,
        });
      }
    }
  }
  return statements;
}

export async function migrationLockViolations(sql) {
  const lines = sql.split("\n");
  const statements = await parsedStatements(sql);
  const newTables = new Set(
    statements
      .map(({ node }) => node.CreateStmt)
      .filter((create) => create !== undefined && !create.if_not_exists)
      .map((create) => create.relation.relname),
  );
  const violations = new Set();
  for (const { node, line, inDoBlock } of statements) {
    if (inDoBlock && !DO_BLOCK_STATEMENTS.has(Object.keys(node)[0])) {
      violations.add("ddl-in-do-block");
    }
    const relation = (node.UpdateStmt ?? node.DeleteStmt)?.relation;
    if (relation === undefined || newTables.has(relation.relname)) {
      continue;
    }
    if (BUILD_TOO_LARGE_TABLES.has(relation.relname)) {
      violations.add("backfill-too-large");
      continue;
    }
    const before =
      lines
        .slice(0, line - 1)
        .findLast((text) => text.trim() !== "")
        ?.trim() ?? "";
    if (
      !before.startsWith(BOUNDED_BACKFILL_MARKER) ||
      before.slice(BOUNDED_BACKFILL_MARKER.length).trim() === ""
    ) {
      violations.add("unbounded-backfill");
    }
  }
  return [...violations];
}

export async function checkMigrationLocks(files, baseline) {
  const errors = [];
  const exempt = new Set(baseline);
  for (const [filePath, sql] of files) {
    let ruleIds;
    try {
      ruleIds = await migrationLockViolations(sql);
    } catch (error) {
      throw new Error(`${filePath}: cannot parse migration`, { cause: error });
    }
    if (
      path.basename(path.dirname(filePath)) <= LAST_SHIPPED_TOO_LARGE_BACKFILL
    ) {
      ruleIds = ruleIds.filter((ruleId) => ruleId !== "backfill-too-large");
    }
    if (exempt.has(filePath)) {
      if (ruleIds.length === 0) {
        errors.push(
          `${filePath}: breaks no lock rule; remove it from ${BASELINE_PATH}`,
        );
      }
      continue;
    }
    for (const ruleId of ruleIds) {
      errors.push(`${filePath}: ${ruleId}: ${RULES[ruleId]}`);
    }
  }
  const filePaths = new Set(files.map(([filePath]) => filePath));
  for (const filePath of exempt) {
    if (!filePaths.has(filePath)) {
      errors.push(
        `${filePath}: file not found; remove it from ${BASELINE_PATH}`,
      );
    }
  }
  return errors;
}

const versionParts = (version) => version.split(".").map(Number);

function notNewer(a, b) {
  const [left, right] = [versionParts(a), versionParts(b)];
  const index = left.findIndex((part, at) => part !== right[at]);
  return index === -1 || left[index] < right[index];
}

export function checkDrops(files, warnings, baseline, released) {
  const exempt = new Set(baseline);
  const flagged = new Set();
  const errors = [];
  for (const { file, line, column, rule_name, message } of warnings) {
    if (exempt.has(file) && DROP_RULES.has(rule_name)) {
      flagged.add(file);
    } else {
      errors.push(`${file}:${line}:${column}: ${rule_name}: ${message}`);
    }
  }
  for (const [filePath, sql] of files) {
    if (exempt.has(filePath)) {
      if (!flagged.has(filePath)) {
        errors.push(
          `${filePath}: has no drop or rename; remove it from ${DROPS_BASELINE_PATH}`,
        );
      }
      continue;
    }
    for (const [index, text] of sql.split("\n").entries()) {
      const [rules, reason = ""] = (SQUAWK_IGNORE.exec(text)?.[1] ?? "").split(
        /\s+--\s*/,
      );
      if (!rules.split(",").some((rule) => DROP_RULES.has(rule.trim()))) {
        continue;
      }
      const version = /\b\d+\.\d+\.\d+\b/.exec(reason)?.[0];
      if (version === undefined || !notNewer(version, released)) {
        errors.push(
          `${filePath}:${index + 1}: drop-without-release: Drop or rename an object only after a release that no longer uses it is out, and name that release: "-- squawk-ignore <rule> -- unused since <version>". The latest release is ${released}.`,
        );
      }
    }
  }
  const filePaths = new Set(files.map(([filePath]) => filePath));
  for (const filePath of exempt) {
    if (!filePaths.has(filePath)) {
      errors.push(
        `${filePath}: file not found; remove it from ${DROPS_BASELINE_PATH}`,
      );
    }
  }
  return errors;
}

async function migrationFiles(root) {
  const packages = await fs.readdir(path.join(root, "packages"), {
    withFileTypes: true,
  });
  const files = [];
  for (const entry of packages.filter((item) => item.isDirectory())) {
    const directory = path.join("packages", entry.name, "migrations");
    const names = await fs
      .readdir(path.join(root, directory))
      .catch((error) => {
        if (error.code === "ENOENT") {
          return [];
        }
        throw error;
      });
    for (const name of names
      .filter((folder) => /^\d{14}_.+$/.test(folder))
      .sort()) {
      const filePath = path.join(directory, name, "migration.sql");
      files.push([
        filePath,
        await fs.readFile(path.join(root, filePath), "utf8"),
      ]);
    }
  }
  return files;
}

export async function run({ root }) {
  const [files, baselineText, dropsBaselineText, packageText] =
    await Promise.all([
      migrationFiles(root),
      fs.readFile(path.join(root, BASELINE_PATH), "utf8"),
      fs.readFile(path.join(root, DROPS_BASELINE_PATH), "utf8"),
      fs.readFile(path.join(root, "packages/junior/package.json"), "utf8"),
    ]);
  const errors = await checkMigrationLocks(files, JSON.parse(baselineText));
  const squawk = spawnSync(
    path.join(root, "node_modules/.bin/squawk"),
    ["--reporter", "json", "packages/*/migrations/*/migration.sql"],
    { cwd: root, encoding: "utf8" },
  );
  if (squawk.error) throw squawk.error;
  let warnings;
  try {
    warnings = JSON.parse(squawk.stdout);
  } catch {
    return [...errors, `squawk: ${squawk.stdout}${squawk.stderr}`.trim()];
  }
  errors.push(
    ...checkDrops(
      files,
      warnings,
      JSON.parse(dropsBaselineText),
      JSON.parse(packageText).version,
    ),
  );
  return errors;
}
