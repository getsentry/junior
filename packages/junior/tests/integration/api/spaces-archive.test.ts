import { describe, expect, it } from "vitest";
import { spaceSchema } from "@/api/schema";
import { setThreadArchive } from "@/threads/archive";
import { getThreadStoppedAtMs, resumeThreadTree } from "@/threads/stop-state";
import { getSpaceRoot } from "@/spaces/root";
import {
  apiFor,
  createSpace,
  request,
  send,
  spaceFeed,
  startRootThread,
  startThread,
} from "../../fixtures/spaces-api";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("Space archive API", () => {
  it("stops and archives the Lead's tree when a Space is archived", async () => {
    const ana = apiFor(testApp(), "spaces-archive-ana@example.com");
    const space = await createSpace(ana, "Short project");
    const first = await startRootThread(ana, "short-first", {
      spaceId: space.id,
    });
    const second = await startRootThread(ana, "short-second", {
      spaceId: space.id,
    });
    const done = await startRootThread(ana, "short-done", {
      spaceId: space.id,
    });
    const outside = await startRootThread(ana, "short-outside");
    const thread = await startThread(
      testApp(),
      first,
      "local:spaces-archive-thread",
    );
    const archiveConversation = async (conversationId: string) => {
      const conversation = await testApp().stores.conversations.get({
        conversationId,
      });
      return await request(ana, "POST", "/conversations/archive", {
        applyToChildren: true,
        conversations: [
          {
            conversationId,
            lastSeenAt: new Date(
              conversation?.lastActivityAtMs ?? 0,
            ).toISOString(),
          },
        ],
      });
    };
    // A Conversation archived on its own stays archived after a restore.
    expect((await archiveConversation(done)).status).toBe(200);

    await send(ana, "PATCH", `/${space.id}/archive`, { archived: true });
    // A repeat or concurrent archive keeps the first archive's time.
    await send(ana, "PATCH", `/${space.id}/archive`, { archived: true });
    expect(await spaceFeed(ana, space.id)).toEqual([]);
    expect(
      (await spaceFeed(ana, space.id, "archived"))
        .map((row) => row.conversationId)
        .sort(),
    ).toEqual([first, second, done].sort());
    expect(await getThreadStoppedAtMs(testApp(), first)).toBeDefined();
    expect(await getThreadStoppedAtMs(testApp(), second)).toBeDefined();
    expect(await getThreadStoppedAtMs(testApp(), outside)).toBeUndefined();
    expect(
      (
        await testApp().stores.conversations.get({
          conversationId: outside,
        })
      )?.archivedAtMs,
    ).toBeUndefined();
    expect(
      (
        await testApp().stores.conversations.get({
          conversationId: thread,
        })
      )?.archivedAtMs,
    ).toBeDefined();
    // An archived Space takes no new work.
    expect(
      (
        await request(ana, "POST", "/conversations", {
          idempotencyKey: "short-late",
          message: "One more",
          spaceId: space.id,
        })
      ).status,
    ).toBe(409);

    // A raced second archive keeps the first time, so restore still
    // brings back what the archive archived.
    const lead = await getSpaceRoot(testApp(), space.id);
    await setThreadArchive(testApp(), {
      applyToChildren: true,
      archived: true,
      conversationId: lead.conversationId,
    });
    await send(ana, "PATCH", `/${space.id}/archive`, { archived: false });
    expect(
      (await spaceFeed(ana, space.id)).map((row) => row.conversationId).sort(),
    ).toEqual([first, second].sort());

    // The Space's archive is its Lead's, so archiving the Lead as any root
    // archives the Space.
    expect((await archiveConversation(lead.conversationId)).status).toBe(200);
    expect(
      spaceSchema.parse(await (await send(ana, "GET", `/${space.id}`)).json())
        .archivedAt,
    ).not.toBeNull();

    // A retry after a failed stop stops the tree again, though the stop
    // added activity after what the page saw.
    await resumeThreadTree(testApp(), first, Date.now());
    expect(await getThreadStoppedAtMs(testApp(), first)).toBeUndefined();
    expect(
      (
        await request(ana, "POST", "/conversations/archive", {
          applyToChildren: true,
          conversations: [
            {
              conversationId: lead.conversationId,
              lastSeenAt: new Date(0).toISOString(),
            },
          ],
        })
      ).status,
    ).toBe(200);
    expect(await getThreadStoppedAtMs(testApp(), first)).toBeDefined();

    // A second Space archive stops the Space again too.
    await resumeThreadTree(testApp(), first, Date.now());
    await send(ana, "PATCH", `/${space.id}/archive`, { archived: true });
    expect(await getThreadStoppedAtMs(testApp(), first)).toBeDefined();

    // A restore of the Lead as any root restores the Space row too.
    expect(
      (
        await request(ana, "POST", "/conversations/archive", {
          archived: false,
          conversations: [
            {
              conversationId: lead.conversationId,
              lastSeenAt: new Date(0).toISOString(),
            },
          ],
        })
      ).status,
    ).toBe(200);
  });
});
