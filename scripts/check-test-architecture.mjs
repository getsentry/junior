import fs from "node:fs";
import path from "node:path";
import { readRepoFiles } from "./lib/repo-files.mjs";

const DASHBOARD_E2E_DIR = "packages/junior-dashboard/e2e";
const DASHBOARD_E2E_ROOT = `${DASHBOARD_E2E_DIR}/`;
const TEST_ROOTS = ["packages/junior/tests/integration", DASHBOARD_E2E_DIR];
const DATABASE_TEST_ROOTS = [
  "packages/junior/tests/component",
  "packages/junior/tests/integration",
];
const EMPTY_DATABASE_TESTS = new Set([
  "packages/junior/tests/component/conversation-storage-sql.test.ts",
  "packages/junior/tests/component/memory-plugin-storage.test.ts",
  "packages/junior/tests/component/scheduled-automations-sql.test.ts",
  "packages/junior/tests/integration/concurrent-index-migrations.test.ts",
  "packages/junior/tests/integration/conversation-sql.test.ts",
  "packages/junior/tests/integration/migration-info-messages.test.ts",
  "packages/junior/tests/integration/workspace-snapshot-migration.test.ts",
]);

const AGENT_TEST_ROOTS = ["packages/junior/tests", "packages/junior-evals"];
const AGENT_FIXTURE_ROOT = "packages/junior-evals/src/fixture/";
const AGENT_FIXTURE_ALIAS = "@junior-evals/fixture/";
const JUNIOR_TESTS_ROOT = "packages/junior/tests/";
const AGENT_EVALS_ROOT = "packages/junior-evals/evals/";
const SHARED_WORKER_TEST_ROOTS = [
  `${JUNIOR_TESTS_ROOT}unit/`,
  `${JUNIOR_TESTS_ROOT}component/`,
  `${JUNIOR_TESTS_ROOT}integration/`,
  `${JUNIOR_TESTS_ROOT}fixtures/`,
];
const DASHBOARD_TESTS_DIR = "packages/junior-dashboard/tests";
// Integration tests may not mock any module. These roots may mock only an
// external package.
const MODULE_MOCK_TEST_ROOTS = [
  `${JUNIOR_TESTS_ROOT}unit/`,
  `${JUNIOR_TESTS_ROOT}component/`,
  `${JUNIOR_TESTS_ROOT}fixtures/`,
  "packages/junior-evals/",
  `${DASHBOARD_TESTS_DIR}/`,
];
// A relative mock path that resolves into a package's own source.
const PACKAGE_SOURCE_PATH = /^packages\/[^/]+\/src\//;
// Guardian and classifier evals call one model boundary and do not run the
// agent.
const ISOLATED_EVAL_ROOTS = [
  "packages/junior-evals/evals/classifiers/",
  "packages/junior-evals/evals/guardian/",
];
const AGENT_TEST_BASELINE_PATH = "scripts/test-architecture-baseline.json";
const SOURCE_ROOTS = ["packages/junior/src"];

const RULES = [
  {
    // Slack and LLM fakes go through shared harnesses, not vi.mock.
    message:
      "integration tests must not use vi.mock or vi.doMock; fake only Slack and LLMs through shared harnesses",
    pattern: /\bvi\.(?:doMock|mock)\s*\(/g,
  },
  {
    message:
      "integration tests must run the real agent instead of manufacturing agent outcomes",
    pattern:
      /\bcompletedAgentRun\b|\breturn\s*\(?\s*\{\s*status:\s*["'](?:completed|awaiting_auth|suspended)["']/g,
  },
  {
    message:
      "integration tests must use the model stream instead of a scripted agent runner",
    pattern:
      /\b(?:scriptedAssistantMessageRunner|createApiTurnScriptedRunner)\b/g,
  },
  {
    message:
      "integration tests must compose agent dispatch through production conversation work",
    pattern:
      /\b(?:createAgentDispatchConversationWorker|createAgentDispatchWorkRouter)\s*\(/g,
  },
  {
    message:
      "integration tests must use typed Slack fixtures instead of double casts",
    pattern:
      /\bas\s+unknown\s+as\s+(?:SlackAdapter|SlackThread|Thread|Message)(?:\b|\s*<)/g,
  },
  {
    message:
      "dashboard E2E tests must wait for an observable state instead of a fixed delay",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pattern: /\bwaitForTimeout\s*\(/g,
  },
  {
    message:
      "dashboard E2E tests must leave visual layout and style checks to visual QA",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pattern: /\b(?:boundingBox|getBoundingClientRect|toHaveCSS)\s*\(/g,
  },
  {
    message:
      "dashboard E2E tests must assert the journey outcome instead of broad browser error silence",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pattern:
      /\bcollectBrowserErrors\s*\(|\bpage\.on\s*\(\s*["'](?:console|pageerror)["']/g,
  },
];

const JUNIOR_MODULE_MOCK_RULE = {
  id: "junior-module-mocks",
  message:
    "tests, test fixtures, and evals must not mock Junior modules; build a real app context and pass it in. Mock only an external package",
  count: (file) =>
    MODULE_MOCK_TEST_ROOTS.some((root) => file.path.startsWith(root))
      ? countJuniorModuleMocks(file)
      : 0,
};

/**
 * Rules from the agent test fixture contract. Each rule has a baseline list of
 * the files that break it today. A list can only get shorter.
 */
const AGENT_TEST_RULES = [
  {
    id: "junior-tests-run-agent",
    message:
      "tests in packages/junior/tests must not run the agent; move the test to an eval that uses the agent test fixture",
    pathPrefix: JUNIOR_TESTS_ROOT,
    pattern:
      /\b(?:executeAgentRun|createAgentRunner|createModelAgentRunner(?:ForRun)?|realAgentRunner|createConversationWebHarness|createConversationWorkSlackHarness|createTestChatRuntime|createModelStream|streamReplies|streamScript|mockAnthropicStream)\b/g,
  },
  {
    id: "agent-test-imports",
    message:
      "agent tests must import only the agent test fixture, the public app API, plugin packages, and test libraries",
    pathPrefix: AGENT_EVALS_ROOT,
    count: countForbiddenAgentTestImports,
  },
  {
    id: "model-fakes",
    message:
      "tests must not fake the model; run the real agent through the agent test fixture",
    count: countModelFakes,
  },
  {
    id: "runtime-config-mutation",
    message:
      "tests must not mutate runtime config or reload modules; pass options to createApp() or agent()",
    pattern:
      /\bsetPlugins\(|\bObject\.assign\(\s*botConfig\b|\bvi\.resetModules\(/g,
  },
  {
    // Test files share a worker. Vitest restores env through the
    // `process.env` object, so a test that assigns a new one leaks env into
    // later files.
    id: "process-env-assignment",
    message:
      "tests and test fixtures must change env with vi.stubEnv, not assign a new object to process.env",
    pathPrefix: JUNIOR_TESTS_ROOT,
    count: (file) =>
      SHARED_WORKER_TEST_ROOTS.some((root) => file.path.startsWith(root))
        ? countMatches(file.contents, /\bprocess\.env\s*=(?!=)/g)
        : 0,
  },
  JUNIOR_MODULE_MOCK_RULE,
  {
    id: "runtime-composition",
    message:
      "only the agent test fixture may compose the conversation worker or Slack runtime",
    pattern:
      /\b(?:processConversationQueueMessage|createSlackRuntime|createConversationWork)\(/g,
  },
];

/**
 * Rules for dashboard E2E tests. A spec acts and asserts as a user does.
 * Shared helpers, such as `harness.ts`, are not specs and may do more, so a
 * spec-only rule has a `pathSuffix`. A rule without one also covers the
 * helpers, so moving code out of a spec does not pass it. Each rule has a
 * baseline of the files that break it today.
 */
export const DASHBOARD_SPEC_RULES = [
  {
    id: "dashboard-spec-page-script",
    message:
      "dashboard E2E specs must not run script in the page; assert what the user sees, or move a needed read into a named helper outside the spec",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pathSuffix: ".spec.ts",
    pattern: /\b(?:evaluate|evaluateHandle)\s*\(/g,
  },
  {
    id: "dashboard-spec-synthetic-event",
    message:
      "dashboard E2E specs must not dispatch synthetic events; use real input such as click, fill, press, or setInputFiles",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pathSuffix: ".spec.ts",
    pattern: /\bdispatchEvent\s*\(/g,
  },
  {
    id: "dashboard-spec-selector",
    message:
      "dashboard E2E specs must not pass a CSS or attribute selector to locator(); use getByRole, getByLabel, or getByText",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pathSuffix: ".spec.ts",
    pattern: /\blocator\s*\(\s*["'`]/g,
  },
  {
    id: "dashboard-spec-timing",
    message:
      "dashboard E2E specs must not override timeouts; control time with page.clock and wait for a visible state",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pathSuffix: ".spec.ts",
    pattern: /\btimeout\s*:/g,
  },
  {
    // getsentry/junior#3589 and #3974 wrapped a hover in `toPass` to retry
    // around a race in the page instead of waiting for it to settle.
    id: "dashboard-e2e-retry-loop",
    message:
      "dashboard E2E tests must not retry steps with toPass; wait for the visible state that ends the race, or fix the page so it does not move under the step",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pattern: /\.toPass\s*\(/g,
  },
  {
    // The versions poll and other background reads keep the network busy,
    // so network idle is a guess about timing, not a state.
    id: "dashboard-e2e-network-idle",
    message:
      "dashboard E2E tests must not wait for network idle; wait for the visible state, URL, request, or response that the step needs",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pattern: /["'`]networkidle["'`]/g,
  },
  {
    // A forwarded read runs in the page and in the mock server at once:
    // getsentry/junior#3316 (a response disposed mid-handler) and
    // getsentry/junior#4265 (ECONNRESET on a reused connection).
    id: "dashboard-e2e-route-forward",
    message:
      "dashboard E2E tests must not forward a route to the mock server and edit its response; add the state to src/mock-reporting, or fulfill the whole response",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pattern: /\broute\.fetch\s*\(/g,
  },
  {
    // getsentry/junior#3316 ignored the error that a forwarded read threw
    // when the test ended mid-handler, and so hid a test that ended early.
    id: "dashboard-e2e-ignore-route-errors",
    message:
      "dashboard E2E tests must not ignore route handler errors; end the test after the read or write that the handler serves",
    pathPrefix: DASHBOARD_E2E_ROOT,
    pattern: /\bbehavior\s*:\s*["'`]ignoreErrors["'`]/g,
  },
];

// A kind or person-Source branch outside `kind-behavior.ts`.
const KIND_BRANCH_PATTERNS = [
  // Conversation kind compared to a value, in either order.
  /\b[\w$]*[kK]ind\s*(?:===|!==)\s*["'](?:root|thread|task|automation|lead)["']/g,
  /["'](?:root|thread|task|automation|lead)["']\s*(?:===|!==)\s*(?:[\w$]+\??\.)*[\w$]*[kK]ind\b/g,
  // A person Source check. Narrowing a Source union to use the narrowed
  // Source, such as `source.kind === "slack" ? source.threadTs`, is not one.
  /\bsource(?:\.kind)?\s*(?:===|!==)\s*["'](?:slack|web)["'](?!\s*(?:\?|&&)\s*(?:\{\s*\.\.\.)?(?:[\w$]+\??\.)*source\b)/g,
  /\bswitch\s*\(\s*(?:[\w$]+\??\.)*source\.kind\s*\)/g,
  // Reading the Automation result flag. Its declaration and writes are not.
  /\bdeclaresResult\b(?!\s*\??:)/g,
  // A top-level kind check is a kind branch too.
  /\bisTopLevelKind\(/g,
];

// A field of the parent edge read as a condition. `agentInvocationId` is the
// stored meta key that earlier releases wrote on a parent agent's input.
const EDGE_FIELD_PATTERN =
  /\b(?:parentConversationId|parentToolCallId|agentInvocationId)\b/g;
const EDGE_CONDITION_BEFORE =
  /(?:\bif\s*\(|!|&&|\|\||===|!==|==|!=)\s*(?:[\w$]+\??\.)*$/;
const EDGE_CONDITION_AFTER = /^\s*(?:\?(?![.?:])|&&|\|\||===|!==|==|!=)/;

/** Remove comments, so prose that names a field is not counted. */
function stripComments(contents) {
  return contents.replace(/\/\*[\s\S]*?\*\/|(?<![:"'`\w])\/\/.*$/gm, "");
}

/** Rewrite `a["b"]` and `a?.["b"]` as `a.b` and `a?.b`, so both forms match. */
function normalizeBracketAccess(contents) {
  return contents.replace(
    /(\?\.)?\[(["'])([A-Za-z_$][\w$]*)\2\]/g,
    (_match, optional, _quote, name) => `${optional ? "?." : "."}${name}`,
  );
}

/** Count kind, parent-edge, and person-Source branches in one file. */
function countKindBranches(file) {
  const code = normalizeBracketAccess(stripComments(file.contents));
  let count = 0;
  for (const pattern of KIND_BRANCH_PATTERNS) {
    count += countMatches(code, pattern);
  }
  for (const match of code.matchAll(EDGE_FIELD_PATTERN)) {
    const before = code.slice(Math.max(0, match.index - 120), match.index);
    const after = code.slice(match.index + match[0].length);
    if (
      EDGE_CONDITION_BEFORE.test(before) ||
      EDGE_CONDITION_AFTER.test(after.slice(0, 8))
    ) {
      count += 1;
    }
  }
  return count;
}

/**
 * Rules for runtime source. Conversation kind and the person who opened a
 * Turn decide behavior only in `kind-behavior.ts`. The baseline lists the
 * legacy sites that still branch.
 */
export const SOURCE_RULES = [
  {
    id: "kind-behavior",
    message:
      "branch on Conversation kind, the parent edge, declaresResult, or a person Source only in conversations/kind-behavior.ts; read turnBehavior instead",
    pathPrefix: "packages/junior/src/",
    exclude: ["packages/junior/src/conversations/kind-behavior.ts"],
    count: countKindBranches,
  },
];

const IMPORT_PATTERN =
  /\bimport\s+(type\s+)?(?:[^"';]*?\s+from\s+)?["']([^"']+)["']|\bimport\(\s*["']([^"']+)["']\s*\)/g;

/** Count value imports from outside the fixture, the public app API, plugin packages, and test libraries. */
function countForbiddenAgentTestImports(file) {
  let count = 0;
  for (const match of file.contents.matchAll(IMPORT_PATTERN)) {
    const typeOnly = Boolean(match[1]);
    const source = match[2] ?? match[3];
    if (!allowedAgentTestImport(file.path, source, typeOnly)) count += 1;
  }
  return count;
}

function allowedAgentTestImport(filePath, source, typeOnly) {
  if (/^(?:vitest|vitest-evals)(?:\/|$)/.test(source)) return true;
  if (typeOnly && source.startsWith("@sentry/")) return true;
  // Tests configure the agent as a host does: the public app API and plugin
  // packages. Test helpers and the dashboard are not public API.
  if (
    /^@sentry\/junior(?:-(?!testing$|evals$|dashboard$)[a-z-]+)?$/.test(source)
  ) {
    return true;
  }
  if (source.startsWith(AGENT_FIXTURE_ALIAS)) return true;
  if (!source.startsWith(".")) return false;
  const resolved = path.posix.normalize(
    path.posix.join(path.posix.dirname(filePath), source),
  );
  // Fixture imports use the alias; relative imports stay inside evals.
  return resolved.startsWith(AGENT_EVALS_ROOT);
}

const MODULE_MOCK_PATTERN =
  /\bvi\.(?:doMock|mock)\(\s*(?:import\(\s*)?["'`]([^"'`]+)["'`]/g;

/** Count `vi.mock` and `vi.doMock` calls whose target is a Junior module. */
function countJuniorModuleMocks(file) {
  let count = 0;
  for (const [, source] of file.contents.matchAll(MODULE_MOCK_PATTERN)) {
    if (isJuniorModule(file.path, source)) count += 1;
  }
  return count;
}

function isJuniorModule(filePath, source) {
  if (/^(?:@\/|#junior\/|@sentry\/junior(?:-[\w-]+)?(?:\/|$))/.test(source)) {
    return true;
  }
  if (!source.startsWith(".")) return false;
  const resolved = path.posix.normalize(
    path.posix.join(path.posix.dirname(filePath), source),
  );
  return PACKAGE_SOURCE_PATH.test(resolved);
}

function agentRuleApplies(rule, filePath) {
  if (filePath.startsWith(AGENT_FIXTURE_ROOT)) return false;
  if (rule.exclude?.includes(filePath)) return false;
  if (rule.pathPrefix && !filePath.startsWith(rule.pathPrefix)) return false;
  if (rule.pathSuffix && !filePath.endsWith(rule.pathSuffix)) return false;
  if (
    rule.pathPrefix === AGENT_EVALS_ROOT &&
    ISOLATED_EVAL_ROOTS.some((root) => filePath.startsWith(root))
  ) {
    return false;
  }
  return true;
}

const MODEL_FAKE_PATTERN =
  /\bvi\.(?:doMock|mock)\(\s*["'](?:@earendil-works\/pi-agent-core|@\/chat\/pi\/client)["']|\bclass\s+MockAgent\b|\b(?:createFauxCore|fauxAssistantMessage)\b|\b(?:completeDecision|completeObject|completeText)\s*:|\bhttp\.\w+\(\s*["'`]https:\/\/ai-gateway\.vercel\.sh|\bapp\.\w+\(\s*["'`]\/v[14]\//g;

// A gateway URL kept in a constant, which an MSW handler then fakes.
const GATEWAY_URL_CONSTANT =
  /\bconst\s+(\w+)\s*=\s*["'`]https:\/\/ai-gateway\.vercel\.sh[^"'`]*["'`]/g;

// Handlers that may answer the model. Each text starts at its match, with
// whitespace ignored. Every entry but the gateway fixture's is meant to
// shrink.
const MODEL_FAKE_EXEMPTIONS = new Map([
  // The gateway fixture forwards to the AI emulator, and answers only the
  // embeddings that `emulate` 0.15.0 lacks. Remove the embeddings routes
  // when upstream serves them.
  [
    "packages/junior/tests/fixtures/ai-gateway.ts",
    [
      'http.all("https://ai-gateway.vercel.sh/*"',
      'http.post("https://ai-gateway.vercel.sh/v4/ai/embedding-model"',
      'app.post("/v4/ai/embedding-model"',
      'app.post("/v1/embeddings"',
    ],
  ],
  // search.test.ts needs a vector and a token count per text, reranking
  // needs scores per document, and `rejectNextEmbedding` needs a 400, which
  // the emulator cannot script.
  [
    "packages/junior/tests/fixtures/retrieval-models.ts",
    [
      "http.post(`${GATEWAY_URL}/embedding-model`",
      "http.post(`${GATEWAY_URL}/reranking-model`",
    ],
  ],
  // The emulator answers transcription with one fixed transcript, with no
  // speakers, sounds, or word timings.
  [
    "packages/junior/tests/integration/tools/transcribe-audio.test.ts",
    ["http.post(TRANSCRIPTION_MODEL_URL"],
  ],
  // The AI SDK client tests read the request body, such as
  // `maxOutputTokens`, and need set cache and reasoning token counts, a 5xx,
  // and gateway cost metadata. The emulator records none of the body and
  // counts tokens from text.
  [
    "packages/junior/tests/unit/pi/client.test.ts",
    ["http.post(`${GATEWAY_URL}/${route}`"],
  ],
  // Web search needs a parallel search result that AI Gateway ran, and the
  // emulator cannot answer with provider tool results.
  [
    "packages/junior/tests/unit/web/web-search.test.ts",
    ["http.post(LANGUAGE_MODEL_URL"],
  ],
]);

// Matches of MSW handlers whose URL is a gateway URL constant.
function gatewayConstantHandlers(contents) {
  return [...contents.matchAll(GATEWAY_URL_CONSTANT)].flatMap(([, name]) => [
    ...contents.matchAll(
      new RegExp(`\\bhttp\\.\\w+\\(\\s*(?:${name}\\b|\`\\$\\{${name}\\})`, "g"),
    ),
  ]);
}

// Whether `contents` from `index` starts with `text`, ignoring whitespace.
function startsWithIgnoringSpace(contents, index, text) {
  const want = text.replace(/\s+/g, "");
  let found = 0;
  for (let at = index; at < contents.length && found < want.length; at++) {
    if (/\s/.test(contents[at])) continue;
    if (contents[at] !== want[found]) return false;
    found++;
  }
  return found === want.length;
}

function countModelFakes(file) {
  const exempt = MODEL_FAKE_EXEMPTIONS.get(file.path) ?? [];
  return [
    ...file.contents.matchAll(MODEL_FAKE_PATTERN),
    ...gatewayConstantHandlers(file.contents),
  ].filter(
    (match) =>
      !exempt.some((text) =>
        startsWithIgnoringSpace(file.contents, match.index, text),
      ),
  ).length;
}

/** Count baseline rule violations by rule and file. */
export function collectAgentTestViolations(files, rules = AGENT_TEST_RULES) {
  const violations = {};
  for (const rule of rules) {
    const byFile = {};
    for (const file of files) {
      if (!agentRuleApplies(rule, file.path)) continue;
      const actual = rule.count
        ? rule.count(file)
        : countMatches(file.contents, rule.pattern);
      if (actual > 0) byFile[file.path] = actual;
    }
    violations[rule.id] = byFile;
  }
  return violations;
}

/**
 * Report agent test contract violations above the baseline. A baseline entry
 * that is now too high must be lowered, so each list only gets shorter.
 */
export function checkAgentTestArchitecture(
  files,
  baseline,
  rules = AGENT_TEST_RULES,
) {
  const errors = [];
  const violations = collectAgentTestViolations(files, rules);
  for (const rule of rules) {
    const actualByFile = violations[rule.id];
    const allowedByFile = baseline[rule.id] ?? {};
    for (const [filePath, actual] of Object.entries(actualByFile)) {
      const allowed = allowedByFile[filePath] ?? 0;
      if (actual > allowed) {
        errors.push(
          allowed === 0
            ? `${filePath}: ${rule.message} (${actual} found)`
            : `${filePath}: ${rule.message} (${actual} found; its baseline is ${allowed} and can only go down)`,
        );
      }
    }
    for (const [filePath, allowed] of Object.entries(allowedByFile)) {
      const actual = actualByFile[filePath] ?? 0;
      if (actual < allowed) {
        errors.push(
          `${filePath}: ${rule.id} baseline allows ${allowed} but ${actual} found; lower the entry in ${AGENT_TEST_BASELINE_PATH}`,
        );
      }
    }
  }
  return errors;
}

function countMatches(contents, pattern) {
  return Array.from(contents.matchAll(pattern)).length;
}

/** Report integration test architecture violations. */
export function checkIntegrationTestArchitecture(files) {
  const errors = [];

  for (const rule of RULES) {
    for (const file of files) {
      if (rule.pathPrefix && !file.path.startsWith(rule.pathPrefix)) {
        continue;
      }
      const actual = countMatches(file.contents, rule.pattern);
      if (actual > 0) {
        errors.push(`${file.path}: ${rule.message} (${actual} found)`);
      }
    }
  }

  return errors;
}

/** Report SQL fixture boundary violations. */
export function checkDatabaseTestFixtures(files) {
  const errors = [];
  for (const file of files) {
    const directFixtureImports = countMatches(
      file.contents,
      /(?:fixtures\/postgres\/fixture|@sentry\/junior-testing\/postgres)/g,
    );
    if (directFixtureImports > 0) {
      errors.push(
        `${file.path}: database tests must import fixtures through tests/fixtures/sql (${directFixtureImports} found)`,
      );
    }
    const legacyFixtures = countMatches(
      file.contents,
      /\bcreateLocalJuniorSqlFixture\b/g,
    );
    if (legacyFixtures > 0) {
      errors.push(
        `${file.path}: database tests must use createJuniorSqlFixture or createEmptyJuniorSqlFixture (${legacyFixtures} found)`,
      );
    }
    const emptyFixtures = countMatches(
      file.contents,
      /\bcreateEmptyJunior(?:Postgres|Sql)Fixture\b/g,
    );
    if (emptyFixtures > 0 && !EMPTY_DATABASE_TESTS.has(file.path)) {
      errors.push(
        `${file.path}: only migration contract tests may use empty Junior SQL fixtures (${emptyFixtures} found)`,
      );
    }
  }
  return errors;
}

/** Check test harness, database fixture, and agent test rules. */
export async function run({ root, files }) {
  const collect = (roots, pattern) =>
    readRepoFiles(
      root,
      files.filter(
        (file) =>
          roots.some((testRoot) => file.startsWith(`${testRoot}/`)) &&
          pattern.test(file),
      ),
    );
  const tests = (roots) => collect(roots, /\.(?:test|spec)\.ts$/);
  const sources = (roots) => collect(roots, /\.(?:ts|mts|mjs)$/);
  const baseline = JSON.parse(
    fs.readFileSync(path.join(root, AGENT_TEST_BASELINE_PATH), "utf8"),
  );
  const errors = [
    ...checkIntegrationTestArchitecture(await tests(TEST_ROOTS)),
    ...checkDatabaseTestFixtures(await tests(DATABASE_TEST_ROOTS)),
    ...checkAgentTestArchitecture(await sources(AGENT_TEST_ROOTS), baseline),
    ...checkAgentTestArchitecture(
      await collect([DASHBOARD_TESTS_DIR], /\.tsx?$/),
      baseline,
      [JUNIOR_MODULE_MOCK_RULE],
    ),
    ...checkAgentTestArchitecture(
      await sources(SOURCE_ROOTS),
      baseline,
      SOURCE_RULES,
    ),
    ...checkAgentTestArchitecture(
      await sources([DASHBOARD_E2E_DIR]),
      baseline,
      DASHBOARD_SPEC_RULES,
    ),
  ];
  if (errors.length === 0) return [];
  return [
    ...errors,
    `Fix the code to follow the rule. Do not rename, alias, or wrap the matched code, and do not add or raise entries in ${AGENT_TEST_BASELINE_PATH}, to pass. See policies/testing.md and policies/evals.md.`,
  ];
}
