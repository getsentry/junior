import type { AppContext } from "@/app/context";
import { describe, expect, it } from "vitest";
import { githubPlugin } from "@sentry/junior-github";
import { recordCodeChange } from "@/chat/code/store";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { juniorThreadParticipants, juniorIdentities } from "@/db/schema";
import { createAgent } from "../fixtures/agent";
import { webTestActor } from "../fixtures/thread";
import { storeThreadMetadataFixture } from "../fixtures/thread-metadata";
import { mockRetrievalModels } from "../fixtures/retrieval-models";
import { useAppContext } from "../fixtures/app-context";
import { useMainTurnEngine } from "../fixtures/main-turn-engine";

useMainTurnEngine();

const testApp = useAppContext({ plugins: [githubPlugin()] });

const INBOX_THREAD_ID = "slack:CINBOX:1700000000.300000";
const LINKS_THREAD_ID = "agent:links-thread";

async function recordOpenThread(
  app: AppContext,
  input: {
    channelId: string;
    threadId: string;
    summary: string;
    title: string;
  },
): Promise<void> {
  await app.stores.threads.recordActivity({
    threadId: input.threadId,
    channelName: input.channelId.toLowerCase(),
    destination: {
      platform: "slack",
      teamId: "T123",
      channelId: input.channelId,
    },
    nowMs: Date.now(),
    source: "slack",
    title: input.title,
    visibility: "public",
  });
  await storeThreadMetadataFixture(app.sql.db(), {
    threadId: input.threadId,
    summary: input.summary,
    throughSeq: 1,
  });
}

function modelInputText(agent: { snapshot(): { messages: unknown[] } }) {
  return JSON.stringify(agent.snapshot().messages);
}

describe("related conversations", () => {
  it("shows a Thread with its root, by title before its first summary", async () => {
    await recordOpenThread(testApp(), {
      channelId: "CINBOX",
      threadId: INBOX_THREAD_ID,
      summary: "BYK is reviewing bundle baselines and snapshot flakes.",
      title: "New Inbox",
    });
    await testApp().stores.threads.createChild({
      childThreadId: LINKS_THREAD_ID,
      kind: "thread",
      parentThreadId: INBOX_THREAD_ID,
      nowMs: Date.now(),
      title: "Open external links in new tabs",
    });
    const requester = await resolveViewerUser(testApp(), webTestActor.email);
    const other = await resolveViewerUser(testApp(), "bob@example.com");
    await testApp().sql.db().insert(juniorIdentities).values({
      createdAt: new Date(),
      displayName: "Bob Example",
      id: "identity-bob-slack",
      kind: "user",
      provider: "slack",
      providerSubjectId: "UBOB",
      updatedAt: new Date(),
      userId: other!.id,
    });
    await testApp()
      .sql.db()
      .insert(juniorThreadParticipants)
      .values(
        [requester!, other!].map((user, index) => ({
          lastMessageAt: new Date(Date.now() - index * 1_000),
          rootThreadId: INBOX_THREAD_ID,
          userId: user.id,
        })),
      );
    await recordCodeChange(testApp().sql.db(), "github", {
      threadIds: [INBOX_THREAD_ID],
      number: 5401,
      openedAt: new Date(),
      providerId: "5401",
      repository: { name: "getsentry/junior", providerId: "1" },
      state: "open",
      title: "feat(dashboard): Open external links in new tabs",
      updatedAt: new Date(),
    });
    await mockRetrievalModels({
      rerank: (_query, document) => (/new tabs/i.test(document) ? 0.9 : 0.1),
    });
    const agent = await createAgent(testApp());

    await agent.run("Open external links in new tabs");

    const input = modelInputText(agent);
    expect(input).toContain(`- thread_id: ${LINKS_THREAD_ID}`);
    expect(input).toContain(`root_thread_id: ${INBOX_THREAD_ID}`);
    expect(input).toContain("root_title: New Inbox");
    expect(input).toContain("participants: you, Bob Example");
    expect(input).toContain("ref: getsentry/junior#5401");
    expect(input).toContain(
      "title: feat(dashboard): Open external links in new tabs",
    );
    expect(input).toContain(
      "url: https://github.com/getsentry/junior/pull/5401",
    );
    expect(input).not.toContain(`- thread_id: ${INBOX_THREAD_ID}`);
  });
});
