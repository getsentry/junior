import { afterEach, describe, expect, it } from "vitest";
import { getDb, getSqlExecutor } from "@/chat/db";
import { upsertIdentity } from "@/chat/identities/sql";
import { juniorAutomationRuns, juniorAutomations } from "@/db/schema";
import { createAgent } from "../fixtures/agent";
import { closeConversationFixture } from "../fixtures/conversation";

const RUN_FACT =
  "This conversation is a run of event automation evt_alerts. The automation sets where its later runs post";

async function linkAutomationRun(conversationId: string): Promise<void> {
  const creator = await upsertIdentity(getSqlExecutor(), {
    kind: "user",
    provider: "slack",
    providerSubjectId: "U1",
    providerTenantId: "T123",
  });
  await getDb()
    .insert(juniorAutomations)
    .values({
      channelId: "C1",
      createdAtMs: 1_000,
      creatorIdentityId: creator.id,
      creatorSlackUserId: "U1",
      id: "evt_alerts",
      instruction: "Investigate the alert.",
      kind: "event",
      namespace: "sentry",
      record: {} as never,
      status: "active",
      teamId: "T123",
    });
  await getDb().insert(juniorAutomationRuns).values({
    automationId: "evt_alerts",
    conversationId,
    id: "run_alerts",
    status: "completed",
  });
}

function occurrences(text: string, part: string): number {
  return text.split(part).length - 1;
}

describe("Automation run context", () => {
  afterEach(async () => {
    await closeConversationFixture();
  });

  it("tells a person's Turn in a run which Automation it is, once per history", async () => {
    const agent = await createAgent({
      responses: ["First.", "Second.", "Third."],
    });
    await agent.run("What is this?");
    expect(JSON.stringify(agent.snapshot().messages)).not.toContain(RUN_FACT);

    await linkAutomationRun(agent.conversationId());
    await agent.run("Move this to #team-engineering.");
    expect(
      occurrences(JSON.stringify(agent.snapshot().messages), RUN_FACT),
    ).toBe(1);

    // History still shows the fact, so the next Turn does not add it again.
    await agent.run("Thanks.");
    expect(
      occurrences(JSON.stringify(agent.snapshot().messages), RUN_FACT),
    ).toBe(1);
  });
});
