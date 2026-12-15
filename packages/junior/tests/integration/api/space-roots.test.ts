import type { Identity } from "@sentry/junior-plugin-api";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import type { JuniorApiEnv } from "@/api/route";
import { threadDetailReportSchema, spaceSchema } from "@/api/schema";
import { createAgentOperationTool } from "@/chat/tools/operation";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import { createSpaceOperation } from "@/spaces/operations/create-space";
import { removeSpaceOperation } from "@/spaces/operations/remove-space";
import {
  apiFor,
  request,
  send,
  startRootThread,
  startThread,
} from "../../fixtures/spaces-api";
import { signedInViewer } from "../../fixtures/user";
import { context } from "../../fixtures/event-automations";
import { useAppContext } from "../../fixtures/app-context";
import { juniorThreads } from "@/db/schema";
import { eq } from "drizzle-orm";

const testApp = useAppContext();

async function detail(app: Hono<JuniorApiEnv>, threadId: string) {
  const response = await request(
    app,
    "GET",
    `/threads/${encodeURIComponent(threadId)}`,
  );
  expect(response.status).toBe(200);
  return threadDetailReportSchema.parse(await response.json());
}

async function makeSpace(
  app: Hono<JuniorApiEnv>,
  threadId: string,
  body: Record<string, unknown> = {},
): Promise<Response> {
  return await send(app, "POST", "", { threadId, ...body });
}

async function spaceOf(response: Response) {
  expect(response.status).toBe(201);
  return spaceSchema.parse(await response.json());
}

describe("Space roots API", () => {
  it("makes a root Conversation a Space and removes the Space", async () => {
    const ana = apiFor(testApp(), "space-root-ana@example.com");
    const bo = apiFor(testApp(), "space-root-bo@example.com");
    const root = await startRootThread(ana, "root-to-space");
    const thread = await startThread(
      testApp(),
      root,
      "local:space-root-thread",
    );

    // Only a participant makes it, and only a root becomes a Space.
    expect((await makeSpace(bo, root)).status).toBe(404);
    expect((await makeSpace(ana, thread)).status).toBe(409);
    // The root keeps its own visibility and kind.
    expect((await makeSpace(ana, root, { visibility: "private" })).status).toBe(
      400,
    );

    // The Space takes the root's title, visibility, and Participants.
    const space = await spaceOf(await makeSpace(ana, root));
    expect(space).toMatchObject({
      memberCount: 1,
      name: "root-to-space",
      rootThreadId: root,
      viewerIsMember: true,
      visibility: "public",
    });
    expect((await detail(ana, thread)).space).toEqual({
      id: space.id,
      name: space.name,
    });
    expect((await spaceOf(await makeSpace(ana, root))).id).toBe(space.id);

    // It works as any Space: other work moves in, and members set its
    // instructions.
    const other = await startRootThread(ana, "moved-into-new-space");
    expect(
      (
        await request(ana, "PATCH", `/threads/${encodeURIComponent(other)}`, {
          spaceId: space.id,
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await send(ana, "PATCH", `/${space.id}`, {
          instructions: "Keep it short.",
        })
      ).status,
    ).toBe(200);

    // Only a member removes it.
    expect((await send(bo, "DELETE", `/${space.id}`)).status).toBe(403);

    // Removing it deletes the Space and keeps the tree.
    const removed = await send(ana, "DELETE", `/${space.id}`);
    expect(removed.status).toBe(200);
    expect(await removed.json()).toEqual({ threadId: root });
    expect((await send(ana, "GET", `/${space.id}`)).status).toBe(404);
    expect((await detail(ana, root)).space).toBeNull();
    expect((await detail(ana, thread)).space).toBeNull();
    expect(await detail(ana, other)).toMatchObject({
      parentThreadId: root,
      space: null,
    });
    expect((await send(ana, "DELETE", `/${space.id}`)).status).toBe(404);
  });

  it("names a new Space and keeps a private root's Space private", async () => {
    const ana = apiFor(testApp(), "space-root-private@example.com");
    const root = await startRootThread(ana, "private-root", {
      visibility: "private",
    });
    const space = await spaceOf(
      await makeSpace(ana, root, {
        name: " Payroll ",
        instructions: "Be careful.",
      }),
    );
    expect(space).toMatchObject({
      instructions: "Be careful.",
      name: "Payroll",
      visibility: "private",
    });
    expect(await detail(ana, root)).toMatchObject({ displayTitle: "Payroll" });

    // An older writer can leave a root's kind null, and it reads as a thread.
    const legacy = await startRootThread(ana, "legacy-root");
    await testApp()
      .sql.db()
      .update(juniorThreads)
      .set({ kind: null })
      .where(eq(juniorThreads.conversationId, legacy));
    expect(await spaceOf(await makeSpace(ana, legacy))).toMatchObject({
      name: "legacy-root",
    });

    const archived = await startRootThread(ana, "archived-root");
    expect(
      (
        await request(ana, "POST", "/threads/archive", {
          threads: [
            {
              threadId: archived,
              lastSeenAt: (await detail(ana, archived)).lastSeenAt,
            },
          ],
        })
      ).status,
    ).toBe(200);
    expect((await makeSpace(ana, archived)).status).toBe(409);
  });

  it("makes and removes a Space with the agent tools", async () => {
    const email = "space-root-tool@example.com";
    const ana = apiFor(testApp(), email);
    const user = await signedInViewer(testApp(), email);
    const root = await startRootThread(ana, "tool-root");
    const thread = await startThread(testApp(), root, "local:space-root-tool");
    const toolContext = (from: string): ToolRuntimeContext => ({
      ...context(testApp()),
      conversationId: from,
      resolveActorIdentity: async () => ({
        identity: { id: `identity:${user.id}` } as Identity,
        user,
      }),
    });
    const make = (input: { thread_id?: string; name?: string }, from = root) =>
      createAgentOperationTool(
        createSpaceOperation,
        toolContext(from),
      ).execute?.(input, {});
    const remove = (from: string) =>
      createAgentOperationTool(
        removeSpaceOperation,
        toolContext(from),
      ).execute?.({}, {});

    await expect(make({}, thread)).rejects.toThrow(
      "Only a top-level conversation that is in no Space can become a Space.",
    );
    const made = (await make({ name: "Tooling" })) as { id: string };
    expect(made).toMatchObject({
      id: expect.any(String),
      name: "Tooling",
      instructions: null,
    });
    // A child of the root removes the Space that it is in.
    expect(await remove(thread)).toEqual({ thread_id: root });
    await expect(remove(thread)).rejects.toThrow(
      "This conversation is in no Space.",
    );
  });
});
