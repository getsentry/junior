// GitHub activity on each engine: a signed webhook delivery becomes an
// Event that runs a Turn only in the Conversation whose Watch matches it.
import { createHmac } from "node:crypto";
import { githubPlugin } from "@sentry/junior-github";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const SECRET = "parity-github-secret";
const WATCHING = "Watching the pull request.";
const REPORT = "The reviewer asked for coverage.";

/** A signed `issue_comment` delivery on a pull request of getsentry/junior. */
function commentDelivery(deliveryId: string, pullRequest: number) {
  const body = JSON.stringify({
    action: "created",
    installation: { id: 456 },
    repository: { full_name: "getsentry/junior" },
    issue: {
      number: pullRequest,
      pull_request: {
        url: `https://api.github.com/repos/getsentry/junior/pulls/${pullRequest}`,
      },
    },
    comment: {
      body: "please add regression coverage",
      id: 404,
      user: { login: "reviewer" },
    },
  });
  const signature = `sha256=${createHmac("sha256", SECRET).update(body).digest("hex")}`;
  return {
    method: "POST",
    headers: {
      "x-github-delivery": deliveryId,
      "x-github-event": "issue_comment",
      "x-hub-signature-256": signature,
    },
    body,
  };
}

describe.each(ENGINES)(
  "GitHub webhook Events on %s",
  { timeout: 60_000 },
  (engine) => {
    beforeEach(() => {
      vi.stubEnv("GITHUB_INSTALLATION_ID", "456");
      vi.stubEnv("GITHUB_WEBHOOK_SECRET", SECRET);
    });

    describe("intake:github-activity-publishes-events", () => {
      it("runs a Turn only in the Conversation that watches the commented pull request", async () => {
        const fixture = await createEngineFixture({
          engine,
          plugins: [githubPlugin()],
        });
        fixture.model.reply(WATCHING, REPORT);
        await fixture.mention({ text: "watch the PR", ts: THREAD_TS });
        await fixture.drain();
        await fixture.watch({
          conversationId: fixture.conversationId(THREAD_TS),
          events: ["pull_request.comment.created"],
          expiresAtMs: Date.now() + 3_600_000,
          identifier: "getsentry/junior#691",
          intent: "Tell the person about review comments.",
          label: "GitHub PR getsentry/junior#691",
          namespace: "github",
          resourceType: "pull_request",
        });

        // A comment on a pull request that nobody watches.
        const unwatched = await fixture.request(
          "/api/webhooks/github",
          commentDelivery("delivery-other", 692),
        );
        const watched = await fixture.request(
          "/api/webhooks/github",
          commentDelivery("delivery-watched", 691),
        );
        await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
        await fixture.drain();

        expect([unwatched.status, watched.status]).toEqual([202, 202]);
        const prompts = fixture.model.agentPrompts();
        expect(prompts).toHaveLength(2);
        const eventPrompt = messageTexts(prompts[1]!).join("\n");
        expect(eventPrompt).toContain("getsentry/junior#691");
        expect(eventPrompt).toContain("please add regression coverage");
        expect(eventPrompt).not.toContain("getsentry/junior#692");
        expect(fixture.slackPosts(THREAD_TS)).toEqual([WATCHING, REPORT]);
      });
    });
  },
);
