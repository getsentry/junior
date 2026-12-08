import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { reportEvals } from "./report.mjs";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));

async function workspace(t) {
  const root = await mkdtemp(path.join(packageRoot, ".report-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function captureApi(t, respond) {
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(options.headers.Authorization, "Bearer evk_test");
    assert.equal(options.redirect, "error");
    assert.equal(options.method, "POST");
    const body = JSON.parse(options.body);
    requests.push({ url, body });
    return (
      respond?.(requests) ??
      Response.json(
        requests.length === 1
          ? {
              id: "run-1",
              url: "https://evals.sentry.dev/run/run-1",
              scenarios: [],
            }
          : {
              id: "run-1",
              reported: body.scenarios.length,
              total: body.scenarios.length,
            },
      )
    );
  });
  return requests;
}

async function reportFile(root, name = "results.json") {
  const file = path.join(root, name);
  await writeFile(
    file,
    JSON.stringify({
      startTime: 1700000000000,
      testResults: [
        {
          name: "/home/runner/work/junior/junior/packages/junior-evals/evals/guardian/review.eval.ts",
          status: "passed",
          message: "",
          assertionResults: [
            {
              fullName: "Review allows the action",
              status: "passed",
              failureMessages: [],
            },
          ],
        },
      ],
    }),
  );
  return file;
}

test("uploads shards with scores, usage, failures, and PR metadata", async (t) => {
  const root = await workspace(t);
  const report = await reportFile(root);
  const artifact = JSON.parse(await readFile(report, "utf8"));
  const passed = artifact.testResults[0].assertionResults[0];
  passed.duration = 1500;
  passed.meta = {
    eval: {
      scores: [
        { name: "quality", score: 0.8, metadata: { rationale: "Good answer" } },
      ],
    },
    harness: {
      run: {
        output: { answer: "done" },
        session: {
          events: [{ type: "message", role: "user", content: "hello" }],
          metadata: { log_records: [{ message: "runtime diagnostic" }] },
        },
        usage: {
          inputTokens: 10,
          outputTokens: 5,
          totalTokens: 15,
          toolCalls: 2,
          metadata: {
            llmCalls: 3,
            llmDurationMs: 2500,
            costUsd: 0.02,
            cachedInputTokens: 3,
            cacheCreationTokens: 1,
          },
        },
        artifacts: { conversationId: "conversation-1" },
        errors: [],
      },
    },
  };
  artifact.testResults[0].assertionResults.push({
    fullName: "Review fails an assertion",
    status: "failed",
    failureMessages: ["expected allow, got deny"],
  });
  await writeFile(report, JSON.stringify(artifact));
  const second = await reportFile(root, "second.json");
  const shard = JSON.parse(await readFile(second, "utf8"));
  // Each shard runs different eval files.
  shard.testResults[0].name = shard.testResults[0].name.replace(
    "evals/guardian/review.eval.ts",
    "evals/guardian/review-other.eval.ts",
  );
  await writeFile(second, JSON.stringify(shard));
  const event = path.join(root, "event.json");
  const summary = path.join(root, "summary.md");
  await writeFile(
    event,
    JSON.stringify({
      pull_request: {
        number: 42,
        html_url: "https://github.com/getsentry/junior/pull/42",
        user: { login: "author" },
        head: { sha: "head-sha", ref: "feature" },
        base: { sha: "base-sha" },
      },
    }),
  );
  const requests = captureApi(t);
  const url = await reportEvals("behavioral", [report, second], {
    SENTRY_EVALS_API_KEY: "evk_test",
    GITHUB_ACTIONS: "true",
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_EVENT_PATH: event,
    GITHUB_REPOSITORY: "getsentry/junior",
    GITHUB_SHA: "merge-sha",
    GITHUB_ACTOR: "developer",
    GITHUB_RUN_ID: "123",
    GITHUB_RUN_ATTEMPT: "2",
    GITHUB_STEP_SUMMARY: summary,
  });
  assert.equal(url, "https://evals.sentry.dev/run/run-1");
  assert.match(
    await readFile(summary, "utf8"),
    /\[behavioral\]\(https:\/\/evals.sentry.dev\/run\/run-1\)/,
  );
  assert.equal(requests[0].url, "https://evals.sentry.dev/api/runs");
  const created = requests[0].body;
  assert.equal(created.dataset, "junior-behavioral");
  assert.equal(created.name, "junior behavioral / 123 / attempt 2");
  assert.equal(created.created_at, "2023-11-14T22:13:20.000Z");
  assert.equal(created.metadata.result_files, 2);
  assert.deepEqual(created.source, {
    trigger: "pull_request",
    actor: "developer",
    branch: "feature",
    sha: "head-sha",
    base_sha: "base-sha",
    pr_number: 42,
    pr_url: "https://github.com/getsentry/junior/pull/42",
    pr_author: "author",
    commit_url: "https://github.com/getsentry/junior/commit/head-sha",
    run_url: "https://github.com/getsentry/junior/actions/runs/123/attempts/2",
  });
  assert.deepEqual(
    created.scenarios.map(({ name }) => name),
    [
      "evals/guardian/review.eval.ts > Review allows the action",
      "evals/guardian/review.eval.ts > Review fails an assertion",
      "evals/guardian/review-other.eval.ts > Review allows the action",
    ],
  );
  const uploaded = requests.slice(1).flatMap(({ url, body }) => {
    assert.equal(url, "https://evals.sentry.dev/api/runs/run-1/cases");
    assert.equal(body.run_id, "run-1");
    return body.scenarios;
  });
  assert.deepEqual(
    uploaded.map(({ status }) => status),
    ["passed", "failed", "passed"],
  );
  assert.deepEqual(
    uploaded.map(({ name }) => ({ name })),
    created.scenarios,
  );
  assert.deepEqual(uploaded[0].input, [
    { type: "message", role: "user", content: "hello" },
  ]);
  assert.deepEqual(uploaded[0].output.result, { answer: "done" });
  assert.deepEqual(uploaded[0].output.session.events, uploaded[0].input);
  assert.equal(uploaded[0].output.session.metadata, undefined);
  assert.deepEqual(uploaded[0].scores, [
    { name: "quality", score: 0.8, label: null, explanation: "Good answer" },
  ]);
  assert.deepEqual(uploaded[0].otel_metrics, {
    input_tokens: 10,
    output_tokens: 5,
    total_tokens: 15,
    tool_calls: 2,
    llm_calls: 3,
    llm_duration_seconds: 2.5,
    cost_usd: 0.02,
    cache_read_tokens: 3,
    cache_write_tokens: 1,
  });
  assert.equal(uploaded[0].conversation_id, "conversation-1");
  assert.equal(uploaded[1].conversation_id, null);
  assert.equal(uploaded[0].duration_seconds, 1.5);
  assert.equal(uploaded[1].error, "expected allow, got deny");
});

test("reports file setup failures without turning skipped tests into passes", async (t) => {
  const root = await workspace(t);
  const file = await reportFile(root);
  const report = JSON.parse(await readFile(file, "utf8"));
  report.testResults[0].status = "failed";
  report.testResults[0].message = "beforeAll failed";
  report.testResults[0].assertionResults[0].status = "skipped";
  report.testResults.push({
    name: "/home/runner/work/junior/junior/packages/junior-evals/evals/guardian/interrupted.eval.ts",
    status: "passed",
    message: "",
    assertionResults: [
      { fullName: "interrupted", status: "pending", failureMessages: [] },
    ],
  });
  await writeFile(file, JSON.stringify(report));
  const requests = captureApi(t);
  await reportEvals("guardian-agent", [file], {
    SENTRY_EVALS_API_KEY: "evk_test",
  });
  assert.equal(requests.length, 2);
  const [fileError, interrupted] = requests[1].body.scenarios;
  assert.deepEqual(fileError, {
    name: "evals/guardian/review.eval.ts > [file error]",
    status: "error",
    input: null,
    error: "beforeAll failed",
    attributes: { file: "evals/guardian/review.eval.ts" },
  });
  assert.equal(interrupted.status, "error");
  assert.match(interrupted.error, /did not finish/);
});

test("does not contact the API without a key or with duplicate scenarios", async (t) => {
  const root = await workspace(t);
  const file = await reportFile(root);
  const requests = captureApi(t);
  await reportEvals("guardian-agent", ["missing.json"], {});
  await assert.rejects(
    reportEvals("guardian-agent", [file, file], {
      SENTRY_EVALS_API_KEY: "evk_test",
    }),
    /Duplicate scenario names/,
  );
  assert.equal(requests.length, 0);
});

test("surfaces an upload failure without retrying or printing server content", async (t) => {
  const root = await workspace(t);
  const file = await reportFile(root);
  const requests = captureApi(t, (requests) =>
    requests.length === 2
      ? new Response("sensitive server content", { status: 503 })
      : undefined,
  );
  await assert.rejects(
    reportEvals("guardian-agent", [file], { SENTRY_EVALS_API_KEY: "evk_test" }),
    {
      message: "Sentry Evals POST /api/runs/run-1/cases failed (HTTP 503)",
    },
  );
  assert.equal(requests.length, 2);
});

test("rejects a silently ignored scenario", async (t) => {
  const root = await workspace(t);
  const file = await reportFile(root);
  captureApi(t, (requests) =>
    requests.length === 2
      ? Response.json({ id: "run-1", reported: 0, total: 1 })
      : undefined,
  );
  await assert.rejects(
    reportEvals("guardian-agent", [file], { SENTRY_EVALS_API_KEY: "evk_test" }),
    /did not accept the batch of 1 that starts with: evals\/guardian\/review.eval.ts > Review allows the action/,
  );
});

/** Serve Sentry Evals on localhost and route the uploader's fetches to it. */
async function localSentryEvals(t, { failFirstBatch = false } = {}) {
  const state = { names: [], batches: [], inFlight: 0, maxInFlight: 0 };
  const server = createServer(async (request, response) => {
    const send = (status, body) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(body));
    };
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (request.url === "/api/runs") {
      state.names = body.scenarios.map(({ name }) => name);
      return send(200, { id: "run-1", scenarios: [] });
    }
    if (request.url !== "/api/runs/run-1/cases") {
      return send(404, { error: "Not found" });
    }
    const names = body.scenarios.map(({ name }) => name);
    state.batches.push(names);
    if (failFirstBatch && state.batches.length === 1) {
      return send(503, { error: "Unavailable" });
    }
    state.inFlight++;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    // Hold each accepted batch open, so concurrent uploads overlap and the
    // failed batch answers first.
    await new Promise((resolve) => setTimeout(resolve, 50));
    state.inFlight--;
    send(200, {
      id: "run-1",
      reported: names.filter((name) => state.names.includes(name)).length,
      total: names.length,
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, options) =>
    realFetch(url.replace("https://evals.sentry.dev", origin), options),
  );
  return state;
}

/** Write one eval file whose tests have outputs of the given sizes. */
async function sizedReport(root, outputSizes) {
  const file = path.join(root, "sized.json");
  await writeFile(
    file,
    JSON.stringify({
      startTime: 1700000000000,
      testResults: [
        {
          name: "/home/runner/work/junior/junior/packages/junior-evals/evals/guardian/review.eval.ts",
          status: "passed",
          message: "",
          assertionResults: outputSizes.map((size, index) => ({
            fullName: `case ${String(index).padStart(3, "0")}`,
            status: "passed",
            failureMessages: [],
            meta: { eval: { output: "x".repeat(size) } },
          })),
        },
      ],
    }),
  );
  return file;
}

test("uploads every scenario once in concurrent batches to a local endpoint", async (t) => {
  const root = await workspace(t);
  const file = await sizedReport(root, Array(110).fill(10));
  const state = await localSentryEvals(t);
  await reportEvals("guardian-agent", [file], {
    SENTRY_EVALS_API_KEY: "evk_test",
  });
  assert.deepEqual(
    state.batches.map((names) => names.length).sort((a, b) => a - b),
    [10, 25, 25, 25, 25],
  );
  assert.deepEqual(state.batches.flat().sort(), state.names);
  assert.equal(state.maxInFlight, 4);
});

test("keeps batches under the size cap and sends an oversized scenario alone", async (t) => {
  const root = await workspace(t);
  const sizes = [400_000, 400_000, 400_000, 400_000, 1_200_000, 10, 10];
  const file = await sizedReport(root, sizes);
  const state = await localSentryEvals(t);
  await reportEvals("guardian-agent", [file], {
    SENTRY_EVALS_API_KEY: "evk_test",
  });
  assert.deepEqual(state.batches.sort(), [
    [
      "evals/guardian/review.eval.ts > case 000",
      "evals/guardian/review.eval.ts > case 001",
    ],
    [
      "evals/guardian/review.eval.ts > case 002",
      "evals/guardian/review.eval.ts > case 003",
    ],
    ["evals/guardian/review.eval.ts > case 004"],
    [
      "evals/guardian/review.eval.ts > case 005",
      "evals/guardian/review.eval.ts > case 006",
    ],
  ]);
});

test("starts no batch after a failed batch and fails the upload", async (t) => {
  const root = await workspace(t);
  const file = await sizedReport(root, Array(200).fill(10));
  const state = await localSentryEvals(t, { failFirstBatch: true });
  await assert.rejects(
    reportEvals("guardian-agent", [file], { SENTRY_EVALS_API_KEY: "evk_test" }),
    { message: "Sentry Evals POST /api/runs/run-1/cases failed (HTTP 503)" },
  );
  // Only the four batches already in flight reached the server.
  assert.equal(state.batches.length, 4);
  assert.equal(state.inFlight, 0);
});
