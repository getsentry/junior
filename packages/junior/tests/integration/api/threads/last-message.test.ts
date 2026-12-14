import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { readThreadFeed } from "@/threads/list";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { juniorThreadParticipants, juniorThreads } from "@/db/schema";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

async function resolveViewer(email: string) {
  const viewer = await resolveViewerUser(testApp(), email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  return viewer;
}

async function recordActivity(threadId: string, nowMs: number) {
  await testApp().stores.conversations.recordActivity({
    conversationId: threadId,
    destination: { platform: "local", conversationId: threadId },
    nowMs,
    source: "internal",
    title: threadId,
    visibility: "private",
  });
}

let nextMessage = 0;

/** Append one Junior Message and return its time. */
async function appendMessage(
  threadId: string,
  message: { progress?: boolean },
): Promise<string> {
  const index = nextMessage++;
  const createdAtMs = 10_000 + index;
  await testApp().stores.events.append(threadId, [
    {
      createdAtMs,
      data: {
        messageId: `message-${index}`,
        text: `Message ${index}`,
        type: "message",
        role: "assistant",
        ...(message.progress ? { meta: { progress: true } } : undefined),
      },
    },
  ]);
  return new Date(createdAtMs).toISOString();
}

async function feedSummary(
  viewer: Awaited<ReturnType<typeof resolveViewer>>,
  threadId: string,
) {
  const feeds = await Promise.all([
    readThreadFeed(testApp(), { viewer }),
    readThreadFeed(testApp(), { status: "archived", viewer }),
  ]);
  const summary = feeds
    .flatMap((feed) => feed.threads)
    .find((thread) => thread.threadId === threadId);
  if (!summary) throw new Error(`missing ${threadId} in feed`);
  return summary;
}

describe("conversation feed last Message", () => {
  it("does not move the last Message for a progress ack", async () => {
    const threadId = "local:test:last-message-progress";
    await recordActivity(threadId, 1_000);
    const viewer = await resolveViewer("progress-reader@example.com");
    await testApp()
      .sql.db()
      .insert(juniorThreadParticipants)
      .values({
        lastMessageAt: new Date(1_000),
        rootConversationId: threadId,
        userId: viewer.id,
      });
    const replyAt = await appendMessage(threadId, {});

    // A progress ack only says that work continues.
    await appendMessage(threadId, { progress: true });
    await expect(feedSummary(viewer, threadId)).resolves.toMatchObject({
      lastMessageAt: replyAt,
    });
  });

  it("stores the last Message and reads events when a row has none", async () => {
    const threadId = "local:test:last-message-unstored";
    await recordActivity(threadId, 1_000);
    const viewer = await resolveViewer("unstored-reader@example.com");
    await testApp()
      .sql.db()
      .insert(juniorThreadParticipants)
      .values({
        lastMessageAt: new Date(1_000),
        rootConversationId: threadId,
        userId: viewer.id,
      });
    const replyAt = await appendMessage(threadId, {});
    // The append stores the time, so the feed reads no events for it.
    const [stored] = await testApp()
      .sql.db()
      .select({ lastMessageAt: juniorThreads.lastMessageAt })
      .from(juniorThreads)
      .where(eq(juniorThreads.conversationId, threadId));
    expect(stored?.lastMessageAt?.toISOString()).toBe(replyAt);

    // Rows written before the stored time have none.
    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({ lastMessageAt: null })
      .where(eq(juniorThreads.conversationId, threadId));

    await expect(feedSummary(viewer, threadId)).resolves.toMatchObject({
      lastMessageAt: replyAt,
    });
  });
});
