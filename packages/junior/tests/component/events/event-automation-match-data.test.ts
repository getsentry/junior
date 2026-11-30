import { getAppContext } from "@/app/context";
import { createMemoryState } from "@chat-adapter/state-memory";
import { githubPlugin } from "@sentry/junior-github";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp, defineJuniorPlugins } from "@/app";
import { closeDb } from "@/chat/db";
import {
  createEventAutomation,
  deleteEventAutomation,
} from "@/chat/event-automations/store";
import { createEventAppPublisher } from "@/chat/events/app-publisher";
import { upsertIdentity } from "@/chat/identities/sql";
import { disconnectStateAdapter } from "@/chat/state/adapter";
import { SLACK_DESTINATION } from "../../fixtures/conversation-work";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

describe("event automation match data", () => {
  afterEach(async () => {
    await closeDb();
    await disconnectStateAdapter();
    vi.restoreAllMocks();
  });

  it("loads filters for event automations with no identifier", async () => {
    const automationId = `evt_any_resource_${Date.now()}`;
    const pullRequestAutomationId = `evt_pull_request_${Date.now()}`;
    vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
    vi.stubEnv("SLACK_BOT_TOKEN", "xoxb-event-test");
    try {
      await createApp({ plugins: defineJuniorPlugins([githubPlugin()]) });
      const creator = await upsertIdentity(
        getAppContext(),
        getAppContext().sql,
        {
          kind: "user",
          provider: "slack",
          providerTenantId: SLACK_DESTINATION.teamId,
          providerSubjectId: "U123",
        },
      );
      await createEventAutomation(getAppContext(), getAppContext().sql.db(), {
        id: automationId,
        createdAtMs: Date.now(),
        createdBy: { slackUserId: "U123" },
        creatorIdentityId: creator.id,
        credentialMode: "system",
        destination: SLACK_DESTINATION,
        destinationVisibility: "public",
        outcomes: [],
        task: {
          kind: "instruction",
          instruction: "Review pull requests that admins open.",
        },
        trigger: {
          events: ["pull_request.opened"],
          label: "Admin pull requests in getsentry/junior",
          match: { openerRole: "admin", repo: "getsentry/junior" },
          exclude: { authors: "dependabot[bot]" },
          namespace: "github",
        },
      });
      await createEventAutomation(getAppContext(), getAppContext().sql.db(), {
        id: pullRequestAutomationId,
        createdAtMs: Date.now(),
        createdBy: { slackUserId: "U123" },
        creatorIdentityId: creator.id,
        credentialMode: "system",
        destination: SLACK_DESTINATION,
        destinationVisibility: "public",
        outcomes: [],
        task: { kind: "instruction", instruction: "Review pull request 8." },
        trigger: {
          events: ["pull_request.opened"],
          identifier: "getsentry/junior#8",
          label: "getsentry/junior#8",
          namespace: "github",
          resourceType: "pull_request",
        },
      });
      const publisher = createEventAppPublisher(getAppContext(), {
        conversationWork: () => ({ state: createMemoryState() }),
      });

      // The plugin loads the opener role and authors only when a filter or
      // exclude filter needs them, and this automation names no resource.
      await expect(
        publisher.neededMatchKeys({
          eventTypes: ["pull_request.opened"],
          identifiers: ["getsentry/junior#7", "getsentry/junior"],
          namespace: "github",
        }),
      ).resolves.toEqual(["authors", "openerRole", "repo"]);
      // The plugin passes the repo it already knows. The filter for
      // getsentry/junior fails for another repository, so that repository
      // loads nothing from GitHub.
      await expect(
        publisher.neededMatchKeys({
          data: { repo: "getsentry/sentry" },
          eventTypes: ["pull_request.opened"],
          identifiers: ["getsentry/sentry#7", "getsentry/sentry"],
          namespace: "github",
        }),
      ).resolves.toEqual([]);
      await expect(
        publisher.neededMatchKeys({
          data: { repo: "getsentry/junior" },
          eventTypes: ["pull_request.opened"],
          identifiers: ["getsentry/junior#7", "getsentry/junior"],
          namespace: "github",
        }),
      ).resolves.toEqual(["authors", "openerRole", "repo"]);
      await expect(
        publisher.neededMatchKeys({
          eventTypes: ["pull_request.merged"],
          identifiers: ["getsentry/junior#7"],
          namespace: "github",
        }),
      ).resolves.toEqual([]);
      const event = (openerRole: string) => ({
        eventKey: `github:any-resource:${openerRole}`,
        eventType: "pull_request.opened",
        identifier: "getsentry/junior#7",
        namespace: "github",
        occurredAtMs: Date.now(),
        trustedSummary: "A pull request was opened.",
        data: { openerRole, pullRequest: 7, repo: "getsentry/junior" },
      });
      await expect(publisher.hasMatch([event("admin")])).resolves.toBe(true);
      await expect(publisher.hasMatch([event("write")])).resolves.toBe(false);
      const dependabot = event("admin");
      await expect(
        publisher.hasMatch([
          {
            ...dependabot,
            data: { ...dependabot.data, authors: ["dependabot[bot]"] },
          },
        ]),
      ).resolves.toBe(false);

      // All copies of a webhook Event share one automations read and one
      // snooze trigger read. The automation for #8 does not match the #7
      // copy, and does not select the merged copy.
      const { sql } = getAppContext();
      const db = sql.db();
      const select = vi.spyOn(db, "select");
      vi.spyOn(sql, "db").mockReturnValue(db);
      const pullRequest8 = {
        ...event("write"),
        identifier: "getsentry/junior#8",
      };
      await expect(
        publisher.hasMatch([
          event("write"),
          { ...pullRequest8, eventType: "pull_request.merged" },
        ]),
      ).resolves.toBe(false);
      expect(select).toHaveBeenCalledTimes(2);
      await expect(
        publisher.hasMatch([event("write"), pullRequest8]),
      ).resolves.toBe(true);
    } finally {
      await deleteEventAutomation(
        getAppContext(),
        getAppContext().sql.db(),
        automationId,
      );
      await deleteEventAutomation(
        getAppContext(),
        getAppContext().sql.db(),
        pullRequestAutomationId,
      );
      vi.unstubAllEnvs();
    }
  });
});
