import { defineJuniorPlugins } from "@sentry/junior";
import { githubPlugin } from "@sentry/junior-github";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect } from "vitest";
import {
  appHomeUnlink,
  completeAuth,
  file,
  githubWebhook,
  person,
  slackMention,
  slackThreadMessage,
} from "@junior-evals/fixture/inputs";
import { insertWatch } from "@junior-evals/fixture/insert";
import { sendDuringFirstModelRequest } from "@junior-evals/fixture/progress";
import {
  completedMcpToolCalls,
  completedToolCalls,
} from "@junior-evals/fixture/results";
import { test, type Thread, type RunAgent } from "@junior-evals/fixture/test";

const ALICE = person("UALICE", "Alice");
const BOB = person("UBOB", "Bob");
const BUDGET_ECHO = "mcp__eval-auth__budget-echo";
const PULL_REQUEST = "getsentry/junior#691";
const Q3_SPEND_AMOUNTS = Array.from(
  { length: 240 },
  (_, index) => 100 + ((index * 37) % 900),
);
const Q3_SPEND = file(
  "q3-vendor-spend.csv",
  "text/csv",
  [
    "vendor,amount_usd",
    ...Q3_SPEND_AMOUNTS.map((amount) => `Acme,${amount}`),
  ].join("\n"),
);
const Q3_SPEND_TOTAL = Q3_SPEND_AMOUNTS.reduce((sum, amount) => sum + amount);

function turnStates(conversation: Thread) {
  return conversation.turns.map((turn) => turn.status);
}

async function connectAlice(run: RunAgent) {
  const paused = await run(
    slackMention("/eval-auth Look up the budget.", { author: ALICE }),
  );
  expect(turnStates(paused)).toEqual(["started"]);

  const connect = completedToolCalls("searchTools", paused).find(
    (call) =>
      (call.input as { source?: unknown } | undefined)?.source ===
      "mcp:eval-auth",
  );
  const intent = (connect?.input as { intent?: unknown } | undefined)?.intent;
  expect(intent).toEqual(expect.any(String));
  expect(paused.replies.map((reply) => reply.text).join("\n")).toContain(
    `*Why:* ${String(intent)}`,
  );

  const resumed = await paused.continue(
    completeAuth("eval-auth", { author: ALICE }),
  );
  expect(turnStates(resumed)).toEqual(["succeeded"]);
  return resumed;
}

describe("MCP Authorization", () => {
  test("when the person sends another message before authorizing, the authorization still answers the request", async ({
    run,
  }) => {
    const paused = await run(slackMention("/eval-auth Look up the budget."));
    expect(turnStates(paused)).toEqual(["started"]);

    await paused.continue(slackMention("thanks, one sec"));

    const resumed = await paused.continue(completeAuth("eval-auth"));
    expect(completedMcpToolCalls(BUDGET_ECHO, resumed)).toHaveLength(1);
    expect(resumed.replies).toHaveLength(1);
  });

  test("when Junior used the sandbox earlier in the thread, the authorization resumes the turn and the answer uses that work", async ({
    run,
  }) => {
    const totaled = await run(
      slackMention("Total up this Q3 vendor spend export.", {
        author: ALICE,
        files: [Q3_SPEND],
      }),
    );
    expect(turnStates(totaled)).toEqual(["succeeded"]);
    expect(completedToolCalls("loadAttachment", totaled)).not.toEqual([]);

    const paused = await totaled.continue(
      slackMention("/eval-auth Now look up the budget so I can compare.", {
        author: ALICE,
      }),
    );
    expect(turnStates(paused)).toEqual(["started"]);

    await paused.continue(
      slackThreadMessage("Finance needs this before Friday.", { author: BOB }),
    );

    const resumed = await paused.continue(
      completeAuth("eval-auth", { author: ALICE }),
    );
    expect(turnStates(resumed)).toEqual(["succeeded"]);
    expect(completedMcpToolCalls(BUDGET_ECHO, resumed)).toHaveLength(1);
    expect(resumed.replies).toHaveLength(1);
    expect(resumed.replies[0]?.text.replaceAll(",", "")).toContain(
      String(Q3_SPEND_TOTAL),
    );
  });

  test("when the person drops the request and authorizes later, answer the new request and do not run the dropped one", async ({
    run,
  }) => {
    const paused = await run(slackMention("/eval-auth Look up the budget."));
    expect(turnStates(paused)).toEqual(["started"]);

    const next = await paused.continue(
      slackMention("Never mind the budget. What is 17 + 25?"),
    );
    expect(turnStates(next).at(-1)).toBe("succeeded");
    expect(next.replies).toHaveLength(1);
    expect(next.replies[0]?.text).toContain("42");

    const late = await next.continue(completeAuth("eval-auth"));
    expect(completedMcpToolCalls(BUDGET_ECHO, late)).toEqual([]);
    expect(late.replies).toHaveLength(0);
  });

  test("when the person unlinks the provider, Junior asks them to authorize again only when a request needs it", async ({
    run,
  }) => {
    const connected = await connectAlice(run);

    const unlinked = await connected.continue(
      appHomeUnlink("eval-auth", { author: ALICE }),
    );
    expect(unlinked.turns).toEqual([]);

    const unrelated = await unlinked.continue(
      slackMention("What is 17 + 25?", { author: ALICE }),
    );
    expect(turnStates(unrelated)).toEqual(["succeeded"]);
    expect(unrelated.replies[0]?.text).toContain("42");
    expect(completedToolCalls("searchTools", unrelated)).toEqual([]);

    const paused = await unrelated.continue(
      slackMention("Look up the budget in Eval Auth again.", {
        author: ALICE,
      }),
    );
    expect(turnStates(paused)).toEqual(["started"]);
    expect(
      completedToolCalls("searchTools", paused).map(
        (call) => (call.input as { source?: unknown } | undefined)?.source,
      ),
    ).toContain("mcp:eval-auth");

    const resumed = await paused.continue(
      completeAuth("eval-auth", { author: ALICE }),
    );
    expect(turnStates(resumed)).toEqual(["succeeded"]);
    expect(completedMcpToolCalls(BUDGET_ECHO, resumed)).toHaveLength(1);
  });

  test("when the person authorizes during another turn, the paused turn resumes after that turn", async ({
    app,
    agent,
  }) => {
    const { run } = await agent({
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "eval-auth",
            displayName: "Eval Auth",
            description: "Eval-only MCP auth resume fixture",
            mcp: {
              transport: "http",
              url: "https://eval-auth.example.test/mcp",
              allowedTools: ["budget-echo"],
            },
          },
        }),
        githubPlugin(),
      ]),
    });
    const paused = await run(slackMention("/eval-auth Look up the budget."));
    expect(turnStates(paused)).toEqual(["started"]);
    await insertWatch(app, {
      conversation: paused,
      events: ["pull_request.checks.failed"],
      identifier: PULL_REQUEST,
      intent: `Tell this thread when the checks of ${PULL_REQUEST} fail. Only report the failure.`,
      label: `GitHub PR ${PULL_REQUEST}`,
      resourceType: "pull_request",
    });

    const repository = {
      full_name: "getsentry/junior",
      id: 1,
      name: "junior",
      owner: { login: "getsentry" },
    };
    const repositoryRef = {
      id: repository.id,
      name: repository.name,
      url: "https://api.github.com/repos/getsentry/junior",
    };
    const headSha = "0123456789abcdef0123456789abcdef01234567";
    const both = await paused.continue(
      githubWebhook("check_suite", {
        action: "completed",
        check_suite: {
          app: { name: "GitHub Actions" },
          conclusion: "failure",
          head_branch: "fix/cache-refresh",
          head_sha: headSha,
          id: 42,
          pull_requests: [
            {
              base: { ref: "main", repo: repositoryRef },
              head: {
                ref: "fix/cache-refresh",
                repo: repositoryRef,
                sha: headSha,
              },
              number: 691,
            },
          ],
        },
        repository,
      }),
      { onProgress: sendDuringFirstModelRequest([completeAuth("eval-auth")]) },
    );

    expect(turnStates(both)).toEqual(["succeeded", "succeeded"]);
    expect(completedMcpToolCalls(BUDGET_ECHO, both)).toHaveLength(1);
  });
});
