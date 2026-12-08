import type { Identity } from "@sentry/junior-plugin-api";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { JuniorApiEnv } from "@/api/route";
import {
  conversationDetailReportSchema,
  updateConversationResponseSchema,
  spaceSchema,
} from "@/api/schema";
import { createSetConversationSpaceRootTool } from "@/chat/tools/set-conversation-space-root";
import {
  apiFor,
  request,
  send,
  startConversation,
  startThread,
} from "../../fixtures/spaces-api";
import { signedInViewer } from "../../fixtures/user";
import { useAppContext } from "../../fixtures/app-context";
import { juniorConversations } from "@/db/schema";
import { eq } from "drizzle-orm";

const testApp = useAppContext();

async function detail(app: Hono<JuniorApiEnv>, conversationId: string) {
  const response = await request(
    app,
    "GET",
    `/conversations/${encodeURIComponent(conversationId)}`,
  );
  expect(response.status).toBe(200);
  return conversationDetailReportSchema.parse(await response.json());
}

async function setSpaceRoot(
  app: Hono<JuniorApiEnv>,
  conversationId: string,
  body: { spaceRoot: boolean; name?: string },
): Promise<Response> {
  return await request(
    app,
    "PATCH",
    `/conversations/${encodeURIComponent(conversationId)}`,
    { spaceRoot: body.spaceRoot, spaceName: body.name },
  );
}

async function spaceOf(response: Response) {
  expect(response.status).toBe(200);
  return updateConversationResponseSchema.parse(await response.json()).space;
}

describe("Space roots API", () => {
  it("makes a root Conversation a Space and turns the Space back", async () => {
    const ana = apiFor(testApp(), "space-root-ana@example.com");
    const bo = apiFor(testApp(), "space-root-bo@example.com");
    const root = await startConversation(ana, "root-to-space");
    const thread = await startThread(
      testApp(),
      root,
      "local:space-root-thread",
    );

    // Only a participant changes it, and only a root becomes a Space.
    expect((await setSpaceRoot(bo, root, { spaceRoot: true })).status).toBe(
      404,
    );
    expect((await setSpaceRoot(ana, thread, { spaceRoot: true })).status).toBe(
      409,
    );

    // The Space takes the root's title, visibility, and Participants.
    const space = await spaceOf(
      await setSpaceRoot(ana, root, { spaceRoot: true }),
    );
    expect(space).toMatchObject({ name: "root-to-space" });
    const report = spaceSchema.parse(
      await (await send(ana, "GET", `/${space!.id}`)).json(),
    );
    expect(report).toMatchObject({
      memberCount: 1,
      rootConversationId: root,
      viewerIsMember: true,
      visibility: "public",
    });
    expect((await detail(ana, thread)).space).toEqual(space);
    expect(
      await spaceOf(await setSpaceRoot(ana, root, { spaceRoot: true })),
    ).toEqual(space);

    // It works as any Space: other work moves in, and members set its
    // instructions.
    const other = await startConversation(ana, "moved-into-new-space");
    expect(
      (
        await request(
          ana,
          "PATCH",
          `/conversations/${encodeURIComponent(other)}`,
          { spaceId: space!.id },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await send(ana, "PATCH", `/${space!.id}`, {
          instructions: "Keep it short.",
        })
      ).status,
    ).toBe(200);

    // Only the root turns back, and a name is only for a new Space.
    expect((await setSpaceRoot(ana, thread, { spaceRoot: false })).status).toBe(
      409,
    );
    expect(
      (await setSpaceRoot(ana, root, { spaceRoot: false, name: "No" })).status,
    ).toBe(400);

    // Turning it back deletes the Space and keeps the tree.
    expect(
      await spaceOf(await setSpaceRoot(ana, root, { spaceRoot: false })),
    ).toBeNull();
    expect((await send(ana, "GET", `/${space!.id}`)).status).toBe(404);
    expect((await detail(ana, root)).space).toBeNull();
    expect((await detail(ana, thread)).space).toBeNull();
    expect(await detail(ana, other)).toMatchObject({
      parentConversationId: root,
      space: null,
    });
    expect(
      await spaceOf(await setSpaceRoot(ana, root, { spaceRoot: false })),
    ).toBeNull();
  });

  it("names a new Space and keeps a private root's Space private", async () => {
    const ana = apiFor(testApp(), "space-root-private@example.com");
    const root = await startConversation(ana, "private-root", {
      visibility: "private",
    });
    const space = await spaceOf(
      await setSpaceRoot(ana, root, { spaceRoot: true, name: " Payroll " }),
    );
    expect(space).toMatchObject({ name: "Payroll" });
    expect(await detail(ana, root)).toMatchObject({ displayTitle: "Payroll" });
    expect(
      spaceSchema.parse(await (await send(ana, "GET", `/${space!.id}`)).json()),
    ).toMatchObject({ name: "Payroll", visibility: "private" });

    // An older writer can leave a root's kind null, and it reads as a thread.
    const legacy = await startConversation(ana, "legacy-root");
    await testApp()
      .sql.db()
      .update(juniorConversations)
      .set({ kind: null })
      .where(eq(juniorConversations.conversationId, legacy));
    expect(
      await spaceOf(await setSpaceRoot(ana, legacy, { spaceRoot: true })),
    ).toMatchObject({ name: "legacy-root" });

    const archived = await startConversation(ana, "archived-root");
    expect(
      (
        await request(ana, "POST", "/conversations/archive", {
          conversations: [
            {
              conversationId: archived,
              lastSeenAt: (await detail(ana, archived)).lastSeenAt,
            },
          ],
        })
      ).status,
    ).toBe(200);
    expect(
      (await setSpaceRoot(ana, archived, { spaceRoot: true })).status,
    ).toBe(409);
  });

  it("makes and removes a Space with the agent tool", async () => {
    const email = "space-root-tool@example.com";
    const ana = apiFor(testApp(), email);
    const user = await signedInViewer(testApp(), email);
    const root = await startConversation(ana, "tool-root");
    const thread = await startThread(testApp(), root, "local:space-root-tool");
    const call = (
      input: { conversation_id?: string; space_root: boolean },
      from = root,
    ) =>
      createSetConversationSpaceRootTool({
        app: testApp(),
        conversationId: from,
        resolveActorIdentity: async () => ({
          identity: { id: `identity:${user.id}` } as Identity,
          user,
        }),
      }).execute?.(input, {});

    const made = (await call({ space_root: true })) as {
      space: { id: string; name: string };
    };
    expect(made).toEqual({
      conversation_id: root,
      space: { id: expect.any(String), name: "tool-root" },
    });
    await expect(call({ space_root: false }, thread)).rejects.toThrow(
      "Only a Space's root turns back into a plain conversation.",
    );
    expect(
      await call({ conversation_id: root, space_root: false }, thread),
    ).toEqual({ conversation_id: root, space: null });
  });
});
