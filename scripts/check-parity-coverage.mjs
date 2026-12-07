import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/**
 * Parity coverage check. Each row of `behaviors.json` needs a parity test,
 * not a `coreGap` one, that names its id in `describe.each(ENGINES)`, or
 * `engineNeutral`, or a `proof` that no parity test can give, or a `BASELINE`
 * entry, which may only shrink. Each `mainCases` entry cites the line where
 * its test starts, and a `switchable` parity case runs in an engine block.
 */

const BEHAVIORS = "packages/junior/tests/integration/parity/behaviors.json";
const BASELINE = "packages/junior/scripts/parity-uncovered-baseline.json";
const PARITY_TESTS =
  /^packages\/junior\/tests\/integration\/parity\/.+\.test\.ts$/;
const ROW_ID = /^[a-z]+(?:-[a-z]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/;
const QUOTED_ID = /["'`]([a-z]+(?:-[a-z]+)*:[a-z0-9]+(?:-[a-z0-9]+)*)["'`]/g;

const ENGINES_BLOCK = /^(\s*)describe\.each\(ENGINES\)\(/;
const SUITE = /^(\s*)describe\(/;
const TEST = /^(\s*)it(?:\.[a-zA-Z]+(?:\([^)]*\))?)?\(/;
// A test's options follow its title, on its first three lines.
const CORE_GAP = /\bcoreGap\(/;

// The proofs a row can give when no input reaches it through both engines,
// and the case each one must cite.
const PROOFS = {
  // Main's own mechanism, such as its slices, leases and wake markers. Core
  // equivalents are cited as `core-only` cases.
  "main-only": {
    needs: "main-only case",
    cites: (mainCase) => mainCase.path === "main-only",
  },
  // Model or Guardian judgment, which an eval on both engines proves.
  eval: {
    needs: "switchable or engine-neutral eval",
    cites: (mainCase) =>
      mainCase.kind === "eval" &&
      (mainCase.path === "switchable" || mainCase.path === "engine-neutral"),
  },
  // Code that no input reaches, which a test of its own module proves, such
  // as a unit test or a core test that writes the stored rows.
  unit: {
    needs: "unit, component or integration test",
    cites: (mainCase) =>
      ["unit-test", "component-test", "integration-test"].includes(
        mainCase.kind,
      ),
  },
};

/** Return the problem with a row's `proof`, or undefined when it holds. */
export function proofProblem(row) {
  if (row.proof === undefined) return undefined;
  const proof = PROOFS[row.proof];
  if (!proof) {
    return `${BEHAVIORS}: "${row.id}" has proof "${row.proof}". Use one of ${Object.keys(PROOFS).join(", ")}.`;
  }
  if (row.engineNeutral === true) {
    return `${BEHAVIORS}: "${row.id}" is engineNeutral, so it needs no proof.`;
  }
  return (row.mainCases ?? []).some(proof.cites)
    ? undefined
    : `${BEHAVIORS}: "${row.id}" has proof "${row.proof}" but cites no ${proof.needs}.`;
}

/** Return the row ids that one parity test file names in a string literal. */
export function namedRowIds(source) {
  return [...source.matchAll(QUOTED_ID)].map((match) => match[1]);
}

// The first and last line of each call that `open` matches. The formatter
// closes a call on its first line or on a line at its own indentation.
function callBlocks(lines, open) {
  return lines.flatMap((line, index) => {
    const match = open.exec(line);
    if (!match) return [];
    if (/\);?\s*$/.test(line)) return [[index + 1, index + 1]];
    const indent = match[1];
    const end = lines.findIndex(
      (next, after) =>
        after > index &&
        next.startsWith(indent) &&
        /^[)}]/.test(next.slice(indent.length)),
    );
    return [[index + 1, end === -1 ? lines.length : end + 1]];
  });
}

const within = (blocks, line) =>
  blocks.some(([first, last]) => line >= first && line <= last);

/**
 * Return the first and last line of each `describe.each(ENGINES)` block in a
 * test file.
 */
export function engineBlocks(source) {
  return callBlocks(source.split("\n"), ENGINES_BLOCK);
}

/**
 * Return the row ids that a parity test names inside its engine blocks. A
 * `coreGap` test fails on core, so it covers no row: neither the ids it names
 * nor a `describe` whose tests are all `coreGap` tests count.
 */
export function engineBlockRowIds(source) {
  const lines = source.split("\n");
  const blocks = callBlocks(lines, ENGINES_BLOCK);
  const tests = callBlocks(lines, TEST);
  const gaps = tests.filter(([first]) =>
    CORE_GAP.test(lines.slice(first - 1, first + 2).join("\n")),
  );
  const suites = callBlocks(lines, SUITE);
  return lines.flatMap((line, index) => {
    const number = index + 1;
    if (!within(blocks, number) || within(gaps, number)) return [];
    const suite = suites.find(([first]) => first === number);
    if (
      suite &&
      !tests.some(
        ([first]) =>
          first > suite[0] && first <= suite[1] && !within(gaps, first),
      )
    ) {
      return [];
    }
    return namedRowIds(line);
  });
}

const UPDATE_COMMAND = "pnpm parity-coverage:check --update";

// A test title as the source writes it, in any quote.
function titleLiterals(name) {
  return ['"', "'", "`"].flatMap((quote) => [
    `${quote}${name}${quote}`,
    `${quote}${name.replaceAll(quote, `\\${quote}`)}${quote}`,
  ]);
}

// Whether the named test starts on `line`: the title is on that line, or on
// the next one when the formatter broke the call after its parenthesis.
function startsAt(lines, line, name) {
  const titles = titleLiterals(name);
  const has = (text) => titles.some((title) => text?.includes(title));
  return (
    has(lines[line - 1]) ||
    (lines[line - 1]?.trimEnd().endsWith("(") === true && has(lines[line]))
  );
}

/**
 * Move each case whose test now starts on another line of its file to the
 * nearest such line. Return how many cases moved.
 */
export function updateCaseLines(rows, read) {
  let moved = 0;
  for (const mainCase of rows.flatMap((row) => row.mainCases ?? [])) {
    const lines = read(mainCase.file)?.split("\n");
    if (!lines || startsAt(lines, mainCase.line, mainCase.name)) continue;
    const starts = lines.flatMap((_, index) =>
      startsAt(lines, index + 1, mainCase.name) &&
      !startsAt(lines, index, mainCase.name)
        ? [index + 1]
        : [],
    );
    if (starts.length === 0) continue;
    mainCase.line = starts.reduce((best, line) =>
      Math.abs(line - mainCase.line) < Math.abs(best - mainCase.line)
        ? line
        : best,
    );
    moved += 1;
  }
  return moved;
}

/**
 * Report `mainCases` that cite a missing file, a line where the named test
 * does not start, or a `switchable` parity case outside the engine blocks.
 * `read` returns a file's source, or undefined when it does not exist.
 */
export function caseProblems(rows, read) {
  const problems = [];
  for (const row of rows) {
    for (const mainCase of row.mainCases ?? []) {
      const { file, line, name } = mainCase;
      const source = read(file);
      if (source === undefined) {
        problems.push(
          `${BEHAVIORS}: "${row.id}" cites ${file}, which does not exist.`,
        );
        continue;
      }
      if (!startsAt(source.split("\n"), line, name)) {
        problems.push(
          `${BEHAVIORS}: "${row.id}" cites ${file}:${line}, where the test "${name}" does not start. If the test moved in its file, run \`${UPDATE_COMMAND}\`.`,
        );
        continue;
      }
      if (
        PARITY_TESTS.test(file) &&
        mainCase.path === "switchable" &&
        !engineBlocks(source).some(
          ([first, last]) => line >= first && line <= last,
        )
      ) {
        problems.push(
          `${BEHAVIORS}: "${row.id}" cites ${file}:${line}, which is not inside describe.each(ENGINES).`,
        );
      }
    }
  }
  return problems;
}

/**
 * Report rows that no parity test covers and that the baseline does not
 * list, baseline entries that are stale, and test references to unknown
 * rows. `references` maps a test path to the row ids it names. A string
 * whose domain no row has, such as "turn:abc", is not a row id.
 */
export function coverageProblems({ rows, uncovered, references }) {
  const problems = [];
  const ids = new Set();
  for (const row of rows) {
    if (!ROW_ID.test(row.id)) {
      problems.push(`${BEHAVIORS}: "${row.id}" is not a <domain>:<slug> id.`);
    }
    if (ids.has(row.id)) {
      problems.push(`${BEHAVIORS}: "${row.id}" is listed twice.`);
    }
    ids.add(row.id);
  }
  const domains = new Set([...ids].map((id) => id.split(":")[0]));
  const covered = new Set();
  for (const [file, named] of references) {
    for (const id of named) {
      if (ids.has(id)) covered.add(id);
      else if (domains.has(id.split(":")[0])) {
        problems.push(`${file}: "${id}" is not a row in ${BEHAVIORS}.`);
      }
    }
  }
  const listed = new Set();
  for (const id of uncovered) {
    if (listed.has(id)) problems.push(`${BASELINE}: "${id}" is listed twice.`);
    listed.add(id);
    if (!ids.has(id)) {
      problems.push(
        `${BASELINE}: "${id}" is not a row. Remove it, so the list shrinks.`,
      );
    }
  }
  for (const row of rows) {
    const problem = proofProblem(row);
    if (problem) problems.push(problem);
    const exempt =
      covered.has(row.id) ||
      row.engineNeutral === true ||
      (row.proof !== undefined && !problem);
    if (exempt && listed.has(row.id)) {
      problems.push(
        `${BASELINE}: "${row.id}" is covered. Remove it, so the list shrinks.`,
      );
    }
    if (!exempt && !listed.has(row.id)) {
      problems.push(
        `${BEHAVIORS}: "${row.id}" has no parity test. Add a test in tests/integration/parity that names it and runs on both engines.`,
      );
    }
  }
  return problems;
}

/**
 * Check the behavior list, the baseline, and the parity tests. With
 * `--update`, first move each case to the line where its test now starts.
 */
export function run({ root, files, args = [] }) {
  const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
  const listed = new Set(files);
  const references = files
    .filter((file) => PARITY_TESTS.test(file))
    .map((file) => [file, engineBlockRowIds(read(file))]);
  const rows = JSON.parse(read(BEHAVIORS));
  const readListed = (file) => (listed.has(file) ? read(file) : undefined);
  if (args.includes("--update") && updateCaseLines(rows, readListed) > 0) {
    const behaviors = path.join(root, BEHAVIORS);
    fs.writeFileSync(behaviors, `${JSON.stringify(rows, null, 2)}\n`);
    execFileSync(path.join(root, "node_modules/.bin/oxfmt"), [behaviors]);
  }
  return [
    ...coverageProblems({
      rows,
      uncovered: JSON.parse(read(BASELINE)),
      references,
    }),
    ...caseProblems(rows, readListed),
  ];
}
