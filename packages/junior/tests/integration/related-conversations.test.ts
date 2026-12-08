import type { AppContext } from "@/app/context";
import { describe, expect, it } from "vitest";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { juniorConversationParticipants, juniorIdentities } from "@/db/schema";
import { createAgent } from "../fixtures/agent";
import { webTestActor } from "../fixtures/conversation";
import { storeConversationMetadataFixture } from "../fixtures/conversation-metadata";
import { mockRetrievalModels } from "../fixtures/retrieval-models";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const INBOX_CONVERSATION_ID = "slack:CINBOX:1700000000.300000";
const LINKS_THREAD_ID = "agent:links-thread";

// Public Conversations that another person started, with a completed Turn.
async function recordOpenConversation(
  app: AppContext,
  input: {
    channelId: string;
    conversationId: string;
    summary: string;
    title: string;
  },
): Promise<void> {
  await app.stores.conversations.recordActivity({
    conversationId: input.conversationId,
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
  await storeConversationMetadataFixture(app.sql.db(), {
    conversationId: input.conversationId,
    summary: input.summary,
    throughSeq: 1,
  });
}

function modelInputText(agent: { snapshot(): { messages: unknown[] } }) {
  return JSON.stringify(agent.snapshot().messages);
}

describe("related conversations", () => {
  it("shows a Thread with its root, by title before its first summary", async () => {
    await recordOpenConversation(testApp(), {
      channelId: "CINBOX",
      conversationId: INBOX_CONVERSATION_ID,
      summary: "BYK is reviewing bundle baselines and snapshot flakes.",
      title: "New Inbox",
    });
    // A Thread has its spawn title before its first Turn completes.
    await testApp().stores.conversations.createChild({
      childConversationId: LINKS_THREAD_ID,
      kind: "thread",
      parentConversationId: INBOX_CONVERSATION_ID,
      nowMs: Date.now(),
      title: "Open external links in new tabs",
    });
    // The person who asks and one other person take part in the root. The
    // other person's name is only on their Slack Identity.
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
      .insert(juniorConversationParticipants)
      .values(
        [requester!, other!].map((user, index) => ({
          lastMessageAt: new Date(Date.now() - index * 1_000),
          rootConversationId: INBOX_CONVERSATION_ID,
          userId: user.id,
        })),
      );
    await mockRetrievalModels({
      rerank: (_query, document) => (/new tabs/i.test(document) ? 0.9 : 0.1),
    });
    const agent = await createAgent(testApp());

    await agent.run("Open external links in new tabs");

    const input = modelInputText(agent);
    expect(input).toContain(`- conversation_id: ${LINKS_THREAD_ID}`);
    expect(input).toContain(`root_conversation_id: ${INBOX_CONVERSATION_ID}`);
    expect(input).toContain("root_title: New Inbox");
    expect(input).toContain("participants: you, Bob Example");
    expect(input).not.toContain(`- conversation_id: ${INBOX_CONVERSATION_ID}`);
  });
});
