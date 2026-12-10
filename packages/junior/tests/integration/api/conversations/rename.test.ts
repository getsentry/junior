import { CONVERSATION_DETAIL_VERSION_HEADER } from "@/api/schema";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { createJuniorApi } from "@/api";
import { readConversationDetail } from "@/conversations/detail";
import { readConversationFeed } from "@/conversations/list";
import type { JuniorApiEnv } from "@/api/route";
import { updateConversationResponseSchema } from "@/api/schema";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { juniorConversationParticipants } from "@/db/schema";
import { useAppContext } from "../../../fixtures/app-context";

const testApp = useAppContext();

async function authenticatedApi(email: string) {
  const viewer = await resolveViewerUser(testApp(), email);
  if (!viewer) throw new Error(`missing viewer for ${email}`);
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: testApp() }));
  return { app, viewer };
}

function rename(
  app: Hono<JuniorApiEnv>,
  conversationId: string,
  title: string,
) {
  return app.request(`http://localhost/api/conversations/${conversationId}`, {
    body: JSON.stringify({ title }),
    headers: { "content-type": "application/json" },
    method: "PATCH",
  });
}

describe("conversation rename API", () => {
  it("lets a participant rename a conversation for every viewer", async () => {
    const conversationId = "local:test:rename";
    const store = testApp().stores.conversations;
    await store.recordActivity({
      conversationId,
      destination: { platform: "local", conversationId },
      nowMs: 1_000,
      source: "internal",
      title: "Generated title",
      visibility: "public",
    });
    const owner = await authenticatedApi("renamer@example.com");
    const reader = await authenticatedApi("reader@example.com");
    await testApp()
      .sql.db()
      .insert(juniorConversationParticipants)
      .values({
        lastMessageAt: new Date(1_000),
        rootConversationId: conversationId,
        userId: owner.viewer.id,
      });

    const detailPath = `http://localhost/api/conversations/${conversationId}`;
    const etag = (await owner.app.request(detailPath)).headers.get(
      CONVERSATION_DETAIL_VERSION_HEADER,
    )!;

    // A reader who is not a participant cannot change the shared title.
    expect((await rename(reader.app, conversationId, "Taken")).status).toBe(
      404,
    );
    expect((await rename(owner.app, conversationId, "   ")).status).toBe(400);
    // An update sets at least one field, changes the Space one way, and
    // sets the title one way.
    for (const body of [
      {},
      { spaceId: null, spaceRoot: false },
      { title: "One", spaceRoot: true, spaceName: "Two" },
    ]) {
      const refused = await owner.app.request(detailPath, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      });
      expect(refused.status).toBe(400);
    }

    const response = await rename(
      owner.app,
      conversationId,
      "  Checkout fix  ",
    );
    expect(response.status).toBe(200);
    expect(
      updateConversationResponseSchema.parse(await response.json()),
    ).toEqual({ title: "Checkout fix" });

    const feed = await readConversationFeed(testApp(), {
      viewer: owner.viewer,
    });
    expect(
      feed.conversations.find((item) => item.conversationId === conversationId)
        ?.displayTitle,
    ).toBe("Checkout fix");
    // An open detail page revalidates and gets the new title.
    const detail = await reader.app.request(detailPath, {
      headers: { [CONVERSATION_DETAIL_VERSION_HEADER]: etag },
    });
    expect(detail.status).toBe(200);

    // Automatic titles are set once, so later activity keeps the rename.
    await store.recordActivity({
      conversationId,
      nowMs: 2_000,
      title: "Another generated title",
    });
    await expect(
      readConversationDetail(testApp(), conversationId, {
        viewer: reader.viewer,
      }),
    ).resolves.toMatchObject({ displayTitle: "Checkout fix" });
  });
});
