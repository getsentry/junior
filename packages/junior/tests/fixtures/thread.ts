import { type AppContext } from "@/app/context";
import type { StateAdapter } from "chat";
import { eq } from "drizzle-orm";
import { juniorThreads } from "@/db/schema";
import type { WebActor } from "@/chat/actor";
import { projectThreadMessages } from "@/threads/message-projection";
import type { ThreadStore } from "@/threads/store";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { testViewer } from "./user";

const WEB_TEST_EMAIL = "alice@example.com";
export const webTestActor = {
  platform: "web" as const,
  userId: testViewer(WEB_TEST_EMAIL).id,
  email: WEB_TEST_EMAIL,
  fullName: "Alice Example",
  userName: "alice",
} as const satisfies WebActor;

export type ThreadFixture = {
  actor: typeof webTestActor;
  app: AppContext;
  threadStore: ThreadStore;
  state: StateAdapter;
};

export async function createThreadFixture(
  app: AppContext,
): Promise<ThreadFixture> {
  const threadStore = app.stores.threads;
  const state = app.state;
  await state.connect();
  const viewer = await resolveViewerUser(app, webTestActor.email);
  if (!viewer) throw new Error("Expected a web test viewer");
  return {
    actor: { ...webTestActor, userId: viewer.id },
    app,
    threadStore,
    state,
  };
}

export async function storeThreadStop(
  app: AppContext,
  threadId: string,
  stoppedAtMs = Date.now(),
): Promise<void> {
  await app.sql
    .db()
    .update(juniorThreads)
    .set({ stoppedAt: new Date(stoppedAtMs) })
    .where(eq(juniorThreads.threadId, threadId));
}

export async function stoppedThreadMessageTexts(
  app: AppContext,
  threadId: string,
): Promise<string[]> {
  const history = await app.stores.events.loadMessageHistory(threadId);
  return projectThreadMessages(history)
    .filter((message) => message.meta?.skippedReason === "stopped conversation")
    .map((message) => message.text);
}
