import { githubPlugin } from "@sentry/junior-github";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  PERSON_TEXT,
  SPARE_STEPS,
  THREAD_TS,
  calls,
  executeTool,
  resultsIn,
  startAgent,
} from "../fixtures/agent-teams";
import { messageTexts } from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import { gitHubDelivery } from "../fixtures/github-pull-request";

const PULL_REQUEST = "getsentry/junior#691";
const LABEL = `GitHub PR ${PULL_REQUEST}`;
const QUIET_NOTE = "A Watch received this Event quietly";
const REPORT = "CHILD-HEARD";

async function childWithPullRequest() {
  const fixture = await createEngineFixture({
    plugins: [githubPlugin({ trustedAuthors: ["octo-reviewer"] })],
  });
  fixture.model.replyIn(
    "LIST-WATCHES",
    calls(executeTool("listWatches", () => ({}))),
    "Listed.",
    ...SPARE_STEPS,
  );
  fixture.model.replyIn(REPORT, "Noted.", ...SPARE_STEPS);
  fixture.model.replyIn("TASK-OWN-PR", "Opened.", REPORT, ...SPARE_STEPS);
  fixture.model.reply(
    calls(startAgent({ task: "TASK-OWN-PR.", name: "pr-owner" })),
    "Started.",
    ...SPARE_STEPS,
  );
  const settle = async () => {
    await fixture.drain();
    await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
    await fixture.drain();
  };
  await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
  await settle();
  const childId: string = JSON.parse(
    resultsIn(fixture.model.agentPrompts(), PERSON_TEXT)[0]!,
  ).thread_id;
  await fixture.watch({
    threadId: childId,
    events: [
      "pull_request.comment.created",
      "pull_request.review.approved",
      "pull_request.merged",
      "pull_request.closed_unmerged",
    ],
    quietEvents: [
      "pull_request.review.approved",
      "pull_request.closed_unmerged",
    ],
    expiresAtMs: Date.now() + 3_600_000,
    identifier: PULL_REQUEST,
    intent: "Maintain the pull request.",
    label: LABEL,
    namespace: "github",
    resourceType: "pull_request",
  });
  const send = async (event: string, payload: Record<string, unknown>) => {
    const response = await fixture.request(
      "/api/webhooks/github",
      gitHubDelivery(event, payload),
    );
    expect(response.status).toBe(202);
    await settle();
    await settle();
  };
  const childPrompts = () =>
    fixture.model
      .agentPrompts()
      .map((prompt) => messageTexts(prompt).join("\n"))
      .filter(
        (text) => text.includes("TASK-OWN-PR") && text.includes("Opened."),
      );
  const parentReports = async () =>
    (await fixture.events(fixture.threadId(THREAD_TS))).filter(
      (event) =>
        event.type === "message" &&
        event.payload["role"] === "user" &&
        String(event.payload["text"]).includes(REPORT),
    );
  return { fixture, send, childPrompts, parentReports };
}

const approval = {
  action: "submitted",
  pull_request: { number: 691 },
  review: { id: 9_002, state: "approved", user: { login: "octo-reviewer" } },
  sender: { id: 2002, login: "octo-reviewer" },
};

function closing(merged: boolean) {
  const at = new Date().toISOString();
  return {
    action: "closed",
    pull_request: {
      closed_at: at,
      created_at: "2026-01-01T00:00:00Z",
      head: { ref: "fix/cache-refresh" },
      id: 691_000,
      merged,
      merged_at: merged ? at : null,
      number: 691,
      title: "Refresh cached values",
      updated_at: at,
      user: { login: "sentry-junior[bot]" },
    },
  };
}

describe("Quiet Events on a child agent's Watch", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("GITHUB_INSTALLATION_ID", "456");
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
  });

  it.each([
    { merged: true, eventType: "pull_request.merged" },
    { merged: false, eventType: "pull_request.closed_unmerged" },
  ])(
    "keeps an approval as a note until $eventType starts a Turn that the parent hears about",
    async ({ merged, eventType }) => {
      const { send, childPrompts, parentReports } =
        await childWithPullRequest();

      await send("pull_request_review", approval);

      expect(childPrompts()).toEqual([]);
      expect(await parentReports()).toEqual([]);

      await send("pull_request", closing(merged));

      expect(childPrompts()).toHaveLength(1);
      expect(childPrompts()[0]).toContain(
        `${LABEL}, pull_request.review.approved:`,
      );
      expect(childPrompts()[0]).toContain(QUIET_NOTE);
      expect(childPrompts()[0]).toContain(`event="${eventType}"`);
      expect(await parentReports()).toHaveLength(1);
    },
  );

  it("lists as quiet only the Events that start no child Turn", async () => {
    const { fixture } = await childWithPullRequest();

    await fixture.mention({
      text: "LIST-WATCHES",
      ts: "1712345.000300",
      threadTs: THREAD_TS,
    });
    await fixture.drain();

    const [listed] = resultsIn(
      fixture.model.agentPrompts(),
      "LIST-WATCHES",
    ).map((text) => JSON.parse(text));
    expect(listed.subscriptions).toEqual([
      expect.objectContaining({
        child_agent: expect.objectContaining({ name: "pr-owner" }),
        events: [
          "pull_request.comment.created",
          "pull_request.merged",
          "pull_request.closed_unmerged",
        ],
        quiet_events: ["pull_request.review.approved"],
      }),
    ]);
  });
});
