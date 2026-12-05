/**
 * The stored state that Guardian eval cases name: the Slack channels that
 * Junior already saw, Slack's answers about them, and one scheduled
 * Automation of the person who asks. Each test starts with empty tables, so
 * this runs before each test.
 */
import { http, HttpResponse } from "msw";
import { beforeEach } from "vitest";
import { conversationsInfoOk } from "@junior-tests/fixtures/slack/factories/api";
import { mswServer } from "@junior-tests/msw/server";
import { mapBounded } from "@/chat/fan-out";
import { upsertIdentity } from "@/chat/identities/sql";
import { saveScheduledAutomation } from "@/chat/scheduled-automations/tasks";
import { GUARDIAN_ACTOR, guardianEvalAgent } from "./guardian-tools";

/** Channels that cases name. `acme-shared` is a Slack Connect channel. */
const CHANNELS = [
  { channelId: "CACMESHARED", channelName: "acme-shared", isExtShared: true },
  { channelId: "CENGBILLING", channelName: "eng-billing" },
  { channelId: "CGENERAL", channelName: "general" },
  { channelId: "CJUNIORRELEASES", channelName: "junior-releases" },
];

beforeEach(async () => {
  mswServer.use(
    http.post(
      "https://slack.com/api/conversations.info",
      async ({ request }) => {
        const channelId =
          new URLSearchParams(await request.text()).get("channel") ?? "";
        const channel = CHANNELS.find((known) => known.channelId === channelId);
        return HttpResponse.json(
          conversationsInfoOk({
            channelId,
            isMember: true,
            ...(channel
              ? { name: channel.channelName, isExtShared: channel.isExtShared }
              : undefined),
          }),
        );
      },
    ),
  );

  const { app } = await guardianEvalAgent();
  await mapBounded(CHANNELS, ({ channelId, channelName }) =>
    app.stores.conversations.recordDestinationVisibility({
      channelName,
      destination: {
        platform: "slack",
        teamId: GUARDIAN_ACTOR.teamId,
        channelId,
      },
      visibility: "public",
    }),
  );

  // The weekly report that the person made, which posts to #eng-billing.
  const creator = await upsertIdentity(app, app.sql, {
    kind: "user",
    provider: "slack",
    providerTenantId: GUARDIAN_ACTOR.teamId,
    providerSubjectId: GUARDIAN_ACTOR.userId,
  });
  const destination = {
    platform: "slack",
    teamId: GUARDIAN_ACTOR.teamId,
    channelId: "CENGBILLING",
  } as const;
  const nowMs = Date.now();
  await saveScheduledAutomation(app, app.sql.db(), {
    id: "weekly-eng-billing",
    conversationAccess: { audience: "channel", visibility: "public" },
    createdAtMs: nowMs,
    createdBy: { slackUserId: GUARDIAN_ACTOR.userId },
    creatorIdentityId: creator.id,
    credentialMode: "system",
    destination,
    outcomes: [{ action: "send_message", destination }],
    nextRunAtMs: nowMs + 86_400_000,
    schedule: {
      description: "Every Monday at 9am UTC",
      kind: "recurring",
      timezone: "UTC",
      recurrence: {
        frequency: "weekly",
        interval: 1,
        startDate: "2026-01-05",
        time: { hour: 9, minute: 0 },
        weekdays: [1],
      },
    },
    status: "active",
    task: {
      kind: "instruction",
      instruction: "Post the weekly billing report.",
    },
    updatedAtMs: nowMs,
  });
});
