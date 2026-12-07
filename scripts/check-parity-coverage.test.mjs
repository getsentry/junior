import assert from "node:assert/strict";
import test from "node:test";
import {
  caseProblems,
  coverageProblems,
  engineBlockRowIds,
  engineBlocks,
  namedRowIds,
  proofProblem,
  updateCaseLines,
} from "./check-parity-coverage.mjs";

const rows = [
  { id: "intake:a" },
  { id: "intake:b" },
  { id: "delivery:c", engineNeutral: true },
];

test("reads the row ids that a parity test names", () => {
  assert.deepEqual(
    namedRowIds(
      `it("stops", () => { proves("turn-lifecycle:stop-cutoff"); key = "turn:1"; })`,
    ),
    ["turn-lifecycle:stop-cutoff", "turn:1"],
  );
});

test("passes when every row is covered, engine-neutral, or listed", () => {
  assert.deepEqual(
    coverageProblems({
      rows,
      uncovered: ["intake:b"],
      references: [["parity/a.test.ts", ["intake:a", "turn:1"]]],
    }),
    [],
  );
});

test("fails a row with no test that the list does not name", () => {
  const problems = coverageProblems({ rows, uncovered: [], references: [] });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /"intake:a" has no parity test/);
});

test("fails a listed row that a test now covers, so the list shrinks", () => {
  const problems = coverageProblems({
    rows,
    uncovered: ["intake:a", "intake:b", "delivery:c"],
    references: [["parity/a.test.ts", ["intake:a"]]],
  });
  assert.deepEqual(problems.length, 2);
  assert.match(problems[0], /"intake:a" is covered/);
  assert.match(problems[1], /"delivery:c" is covered/);
});

test("fails stale list entries and tests that name unknown rows", () => {
  const problems = coverageProblems({
    rows,
    uncovered: ["intake:b", "intake:gone"],
    references: [["parity/a.test.ts", ["intake:a", "intake:typo"]]],
  });
  assert.equal(problems.length, 2);
  assert.match(problems[0], /"intake:typo" is not a row/);
  assert.match(problems[1], /"intake:gone" is not a row/);
});

test("fails duplicate and malformed row ids", () => {
  const problems = coverageProblems({
    rows: [{ id: "intake:a" }, { id: "intake:a" }, { id: "Bad" }],
    uncovered: ["intake:a", "Bad"],
    references: [],
  });
  assert.match(problems.join("\n"), /"Bad" is not a <domain>:<slug> id/);
  assert.match(problems.join("\n"), /"intake:a" is listed twice/);
});

test("accepts a proof that cites its kind of case, and lists none", () => {
  const proven = [
    {
      id: "turn-lifecycle:lease",
      proof: "main-only",
      mainCases: [
        { kind: "component-test", path: "main-only" },
        { kind: "integration-test", path: "core-only" },
      ],
    },
    {
      id: "tools-guardian:deny",
      proof: "eval",
      mainCases: [{ kind: "eval", path: "engine-neutral" }],
    },
    {
      id: "delivery:invalid",
      proof: "unit",
      mainCases: [{ kind: "unit-test", path: "core-only" }],
    },
  ];
  assert.deepEqual(
    coverageProblems({ rows: proven, uncovered: [], references: [] }),
    [],
  );
  assert.match(
    coverageProblems({
      rows: proven,
      uncovered: ["delivery:invalid"],
      references: [],
    })[0],
    /"delivery:invalid" is covered/,
  );
});

test("fails a proof that cites no case of its kind, or an unknown proof", () => {
  assert.match(
    proofProblem({
      id: "intake:a",
      proof: "eval",
      mainCases: [{ kind: "eval", path: "main-only" }],
    }),
    /cites no switchable or engine-neutral eval/,
  );
  assert.match(proofProblem({ id: "intake:a", proof: "guess" }), /Use one of/);
  assert.match(
    proofProblem({ id: "intake:a", proof: "unit", engineNeutral: true }),
    /needs no proof/,
  );
  const problems = coverageProblems({
    rows: [{ id: "intake:a", proof: "unit", mainCases: [] }],
    uncovered: [],
    references: [],
  });
  assert.equal(problems.length, 2);
  assert.match(problems[1], /"intake:a" has no parity test/);
});

const PARITY = "packages/junior/tests/integration/parity/a.test.ts";
const parityTest = [
  'describe("intake:outside", () => {});',
  'describe.each(ENGINES)("on %s", (engine) => {',
  '  describe("intake:a", () => {',
  '    it("runs on both", async () => {});',
  "  });",
  "});",
  'it("runs once", async () => {});',
].join("\n");

test("finds the lines of each describe.each(ENGINES) block", () => {
  assert.deepEqual(engineBlocks(parityTest), [[2, 6]]);
});

test("counts only the row ids named inside an engine block", () => {
  assert.deepEqual(engineBlockRowIds(parityTest), ["intake:a"]);
});

test("counts no row id that only a coreGap test covers", () => {
  const source = [
    'describe.each(ENGINES)("on %s", (engine) => {',
    '  describe("intake:gap", () => {',
    '    it("fails on core", coreGap(engine), async () => {});',
    "  });",
    '  describe("intake:mixed", () => {',
    '    it("runs on both", async () => {});',
    "    it(",
    '      "fails on core for intake:named",',
    "      coreGap(engine),",
    "      async () => {},",
    "    );",
    "  });",
    "});",
  ].join("\n");
  assert.deepEqual(engineBlockRowIds(source), ["intake:mixed"]);
});

test("passes a case that cites the line where its test starts", () => {
  const rows = [
    {
      id: "intake:a",
      mainCases: [
        { file: PARITY, line: 4, name: "runs on both", path: "switchable" },
      ],
    },
  ];
  assert.deepEqual(
    caseProblems(rows, () => parityTest),
    [],
  );
});

test("fails a case with a missing file, a wrong line, or a parity case outside the engine block", () => {
  const rows = [
    {
      id: "intake:a",
      mainCases: [
        { file: "gone.test.ts", line: 1, name: "x", path: "main-only" },
        { file: PARITY, line: 2, name: "runs on both", path: "switchable" },
        { file: PARITY, line: 7, name: "runs once", path: "switchable" },
      ],
    },
  ];
  const problems = caseProblems(rows, (file) =>
    file === PARITY ? parityTest : undefined,
  );
  assert.equal(problems.length, 3);
  assert.match(problems[0], /gone\.test\.ts, which does not exist/);
  assert.match(problems[1], /:2, where the test "runs on both" does not start/);
  assert.match(
    problems[2],
    /:7, which is not inside describe\.each\(ENGINES\)/,
  );
});

test("moves a case to the line where its test now starts", () => {
  const rows = [
    {
      id: "intake:a",
      mainCases: [
        { file: PARITY, line: 6, name: "runs on both", path: "switchable" },
        { file: PARITY, line: 1, name: "gone", path: "switchable" },
      ],
    },
  ];
  assert.equal(
    updateCaseLines(rows, () => parityTest),
    1,
  );
  assert.deepEqual(
    rows[0].mainCases.map((mainCase) => mainCase.line),
    [4, 1],
  );
});
