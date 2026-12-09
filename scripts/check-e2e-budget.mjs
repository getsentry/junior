import fs from "node:fs";
import path from "node:path";

/**
 * Cost rules for dashboard E2E specs. Each rule bans a pattern whose fix is
 * also cheaper. No cap on test size: a cap splits tests, and each split pays
 * another page load. Baseline counts can only go down.
 */

const E2E_ROOT = "packages/junior-dashboard/e2e/";
const BASELINE_PATH = "scripts/e2e-budget-baseline.json";

// oxfmt closes a call or block at the indent that opened it.
const TEST = {
  start: /^(\s*)test\(/,
  end: (indent) => `^${indent}\\}?\\);\\s*$`,
};
const LOOP = { start: /^(\s*)for \(/, end: (indent) => `^${indent}\\}\\s*$` };
// A test that sets its own time limit, or waits a fixed time instead of for
// a state.
const FIXED_TIME =
  /\btest\.(?:setTimeout|slow)\(|\bsetTimeout\([^;]*?,\s*[1-9][\d_]*\s*\)/g;

const RULES = {
  "variant-loop":
    "dashboard E2E tests must not be declared in a loop; each copy loads the app again, so check the variants in one test, let screenshot() shoot each view, or move the logic to a unit test",
  "fixed-time":
    "dashboard E2E tests must not set their own time limit or wait a fixed time; hold the request with a route until the step needs it, or control time with page.clock",
};

/** Line ranges of each `test(` call, or of each `for` block. */
function blocks(lines, kind) {
  const found = [];
  for (const [index, line] of lines.entries()) {
    const match = kind.start.exec(line);
    if (!match) continue;
    const close = new RegExp(kind.end(match[1]));
    const end = lines.findIndex((next, at) => at > index && close.test(next));
    found.push({
      start: index,
      end: end === -1 ? lines.length - 1 : end,
      indent: match[1].length,
    });
  }
  return found;
}

const count = (text, pattern) => text.match(pattern)?.length ?? 0;

/** Count each rule's violations in one spec file. */
export function countSpecViolations(contents) {
  const lines = contents.split("\n");
  const loops = blocks(lines, LOOP);
  const counts = Object.fromEntries(Object.keys(RULES).map((id) => [id, 0]));
  for (const test of blocks(lines, TEST)) {
    const inLoop = loops.some(
      (loop) =>
        loop.indent < test.indent &&
        loop.start < test.start &&
        test.end <= loop.end,
    );
    if (inLoop) {
      counts["variant-loop"] += 1;
    }
  }
  counts["fixed-time"] = count(contents, FIXED_TIME);
  return counts;
}

/** Count violations by rule and file, for every spec under the E2E root. */
export function collectViolations(files) {
  const violations = Object.fromEntries(
    Object.keys(RULES).map((id) => [id, {}]),
  );
  for (const file of files) {
    if (!file.path.startsWith(E2E_ROOT) || !file.path.endsWith(".spec.ts")) {
      continue;
    }
    for (const [id, actual] of Object.entries(
      countSpecViolations(file.contents),
    )) {
      if (actual > 0) violations[id][file.path] = actual;
    }
  }
  return violations;
}

/**
 * Report helpers that share a file name. Two copies of a helper drift, and a
 * spec imports whichever is nearer.
 */
export function duplicateHelpers(paths) {
  const byName = new Map();
  for (const filePath of paths) {
    if (!filePath.startsWith(E2E_ROOT) || filePath.endsWith(".spec.ts")) {
      continue;
    }
    const name = path.posix.basename(filePath);
    byName.set(name, [...(byName.get(name) ?? []), filePath]);
  }
  return [...byName.values()]
    .filter((copies) => copies.length > 1)
    .map(
      (copies) =>
        `${copies.join(", ")}: dashboard E2E helpers must not share a file name; keep one helper and import it`,
    );
}

/**
 * Report counts above the baseline, and baseline entries that are now too
 * high, so each entry only goes down.
 */
export function checkBudget(violations, baseline) {
  const errors = [];
  for (const [id, message] of Object.entries(RULES)) {
    const actualByFile = violations[id] ?? {};
    const allowedByFile = baseline[id] ?? {};
    for (const [filePath, actual] of Object.entries(actualByFile)) {
      const allowed = allowedByFile[filePath] ?? 0;
      if (actual > allowed) {
        errors.push(
          allowed === 0
            ? `${filePath}: ${message} (${actual} found)`
            : `${filePath}: ${message} (${actual} found; its baseline is ${allowed} and can only go down)`,
        );
      }
    }
    for (const [filePath, allowed] of Object.entries(allowedByFile)) {
      const actual = actualByFile[filePath] ?? 0;
      if (actual < allowed) {
        errors.push(
          `${filePath}: ${id} baseline allows ${allowed} but ${actual} found; lower the entry in ${BASELINE_PATH}`,
        );
      }
    }
  }
  return errors;
}

/** Check the E2E budgets against the baseline. */
export function run({ root, files }) {
  const specs = files
    .filter((file) => file.startsWith(E2E_ROOT) && file.endsWith(".spec.ts"))
    .map((file) => ({
      path: file,
      contents: fs.readFileSync(path.join(root, file), "utf8"),
    }));
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, BASELINE_PATH), "utf8"),
  );
  const errors = [
    ...duplicateHelpers(files),
    ...checkBudget(collectViolations(specs), baseline),
  ];
  if (errors.length === 0) return [];
  return [
    ...errors,
    `Fix the test. Do not add or raise entries in ${BASELINE_PATH} to pass. When you move a test, move its entry.`,
  ];
}
