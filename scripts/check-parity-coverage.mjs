import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const BEHAVIORS = "packages/junior/tests/integration/parity/behaviors.json";
const BASELINE = "packages/junior/scripts/parity-uncovered-baseline.json";
const PARITY_TESTS =
  /^packages\/junior\/tests\/integration\/parity\/.+\.test\.ts$/;
const ROW_ID = /^[a-z]+(?:-[a-z]+)*:[a-z0-9]+(?:-[a-z0-9]+)*$/;
const QUOTED_ID = /["'`]([a-z]+(?:-[a-z]+)*:[a-z0-9]+(?:-[a-z0-9]+)*)["'`]/g;

const ENGINES_BLOCK = /^(\s*)describe\.each\(ENGINES\)\(/;
const SUITE = /^(\s*)describe\(/;
const TEST = /^(\s*)it(?:\.[a-zA-Z]+(?:\([^)]*\))?)?\(/;
const CORE_GAP = /\bcoreGap\(/;

const PROOFS = {
  "main-only": {
    needs: "main-only case",
    cites: (mainCase) => mainCase.path === "main-only",
  },
  eval: {
    needs: "switchable or engine-neutral eval",
    cites: (mainCase) =>
      mainCase.kind === "eval" &&
      (mainCase.path === "switchable" || mainCase.path === "engine-neutral"),
  },
  unit: {
    needs: "unit, component or integration test",
    cites: (mainCase) =>
      ["unit-test", "component-test", "integration-test"].includes(
        mainCase.kind,
      ),
  },
};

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

export function namedRowIds(source) {
  return [...source.matchAll(QUOTED_ID)].map((match) => match[1]);
}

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

export function engineBlocks(source) {
  return callBlocks(source.split("\n"), ENGINES_BLOCK);
}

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

function titleLiterals(name) {
  return ['"', "'", "`"].flatMap((quote) => [
    `${quote}${name}${quote}`,
    `${quote}${name.replaceAll(quote, `\\${quote}`)}${quote}`,
  ]);
}

function startsAt(lines, line, name) {
  const titles = titleLiterals(name);
  const has = (text) => titles.some((title) => text?.includes(title));
  return (
    has(lines[line - 1]) ||
    (lines[line - 1]?.trimEnd().endsWith("(") === true && has(lines[line]))
  );
}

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
