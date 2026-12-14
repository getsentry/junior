import { expect, it } from "vitest";
import { readThreadDetail } from "@/threads/detail";
import { recordToolReply } from "@/threads/tool-replies";
import { createThreadFixture } from "../../fixtures/thread";
import { signedInViewer } from "../../fixtures/user";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

it("shows a reply that a plugin tool posted once, and keeps it out of the tool result", async () => {
  const fixture = await createThreadFixture(testApp());
  const threadId = "local:web:tool-replies";
  await fixture.conversationStore.recordActivity({
    conversationId: threadId,
    actor: { email: fixture.actor.email, fullName: fixture.actor.fullName },
    destination: { platform: "local", conversationId: threadId },
    source: "web",
    visibility: "private",
    title: "Tool replies",
    nowMs: Date.now(),
  });
  const url = "https://example.com/pull/1#comment-7";
  const text = "The empty state reuses the skeleton now.";
  const post = () =>
    recordToolReply(testApp(), {
      conversationId: threadId,
      plugin: "forge",
      result: { target: "comment", url, reply: { text, url } },
      toolCallId: "comment-1",
    });

  await expect(post()).resolves.toEqual({ target: "comment", url });
  // A retried tool call records no second reply.
  await post();

  const history = await testApp().stores.events.loadHistory(threadId);
  const posted = history.filter((event) => event.data.type === "reply_posted");
  expect(posted).toHaveLength(1);
  const detail = await readThreadDetail(testApp(), threadId, {
    viewer: await signedInViewer(testApp(), fixture.actor.email),
  });
  expect(
    detail?.events.find((event) => event.seq === posted[0]?.seq)?.data,
  ).toEqual({ type: "reply_posted", plugin: "forge", text, url });
});
