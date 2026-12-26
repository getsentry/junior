import * as acp from "@agentclientprotocol/sdk";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { createAcpThreads } from "@/api/acp/threads";
import { createEngineContext } from "@/turn-steps/engine-context";
import { requestAttachmentDeletion } from "@/chat/attachments/store";
import {
  ACP_TEST_URL,
  initializeAndAuthenticate,
  withAcpClient,
} from "../fixtures/acp-http";
import { heldReply } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { patchConfig } from "../fixtures/config";
import { createEngineFixture } from "../fixtures/engine";
import { createWaitUntilCollector } from "../fixtures/wait-until";

const testApp = useAppContext();
const ORIGIN = new URL(ACP_TEST_URL).origin;
const DOT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const newSession = { cwd: "/", mcpServers: [] };

async function acpFixture() {
  const fixture = await createEngineFixture({ dashboardUrl: ORIGIN });
  const app = new Hono();
  app.all("*", async ({ req: { raw } }) => {
    return await fixture.request(raw.url, {
      method: raw.method,
      headers: raw.headers,
      body: raw.body ? await raw.arrayBuffer() : undefined,
    });
  });
  const updates: acp.SessionUpdate[] = [];
  return {
    client: {
      app,
      email: "alice@example.com",
      state: fixture.state,
      onUpdate: (update: acp.SessionUpdate) => {
        if (update.sessionUpdate !== "session_info_update") {
          updates.push(update);
        }
      },
    },
    fixture,
    updates,
  };
}

async function openSession(context: acp.ClientContext): Promise<string> {
  await initializeAndAuthenticate(context);
  return z
    .object({ sessionId: z.string() })
    .parse(await context.request(acp.methods.agent.session.new, newSession))
    .sessionId;
}

function toolStatus(status: acp.ToolCallStatus): acp.SessionUpdate {
  return {
    sessionUpdate: "tool_call_update",
    toolCallId: "cancelled-call",
    status,
  };
}

async function promptMessageIds(
  { events }: Pick<Awaited<ReturnType<typeof createEngineFixture>>, "events">,
  threadId: string,
): Promise<string[]> {
  return (await events(threadId))
    .filter(({ type }) => type === "turn_started")
    .flatMap(
      ({ payload }) =>
        z.object({ inputMessageIds: z.array(z.string()) }).parse(payload)
          .inputMessageIds,
    );
}

async function replayPrompt(
  threadId: string,
  messageId: string | undefined,
): Promise<acp.SessionUpdate[]> {
  if (!messageId) throw new Error("The Turn has no prompt");
  const app = patchConfig(testApp(), { dashboard: { baseURL: ORIGIN } });
  const threads = createAcpThreads(app, {
    sql: app.sql,
    coreTurns: createEngineContext(app),
    eventStore: app.stores.events,
    state: app.state,
    waitUntil: createWaitUntilCollector().fn,
  });
  const updates: acp.SessionUpdate[] = [];
  let afterCursor = 0;
  for (let read = 0; read < 10; read += 1) {
    const page = await threads.readTurn({
      afterCursor,
      threadId,
      messageId,
      turnId: messageId,
    });
    updates.push(...page.updates);
    if (page.terminal) return updates;
    afterCursor = page.cursor;
  }
  throw new Error("The replayed prompt did not end");
}

describe("ACP tool activity", { timeout: 60_000 }, () => {
  it("streams tool activity and delivered files, and shows the files again on load", async () => {
    const { client, fixture, updates } = await acpFixture();
    const longName = `${"a".repeat(108)}🎉`;
    const first = heldReply({
      text: "",
      toolCalls: [
        {
          name: "bash",
          arguments: {
            cwd: "/vercel/sandbox",
            command: "printf 'a,b' > \"report [1].csv\"",
          },
        },
      ],
    });
    fixture.model.reply(
      first,
      {
        text: "",
        toolCalls: [
          { name: "readFile", arguments: { path: `${longName}.txt` } },
        ],
      },
      {
        text: "",
        toolCalls: [
          {
            name: "sendFiles",
            arguments: { files: [{ path: "report [1].csv" }] },
          },
        ],
      },
      "FILES-DONE",
    );
    let sessionId = "";
    const run = withAcpClient(testApp(), {
      ...client,
      run: async (context) => {
        sessionId = await openSession(context);
        await context.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text: "Send me the report." }],
        });
        const live = updates.splice(0);
        await context.request(acp.methods.agent.session.load, {
          ...newSession,
          sessionId,
        });
        await vi.waitFor(() => {
          expect(updates).toHaveLength(3);
        });
        return { live, loaded: updates.splice(0) };
      },
    });
    await first.requested;
    first.release();
    await fixture.drain();

    const { live, loaded } = await run;
    const [delivered] = (await fixture.events(sessionId)).filter(
      (event) => event.type === "attachments_delivered",
    );
    const { attachments } = z
      .object({ attachments: z.array(z.object({ id: z.string() })) })
      .parse(delivered?.payload);
    const url = `${ORIGIN}/api/threads/${encodeURIComponent(sessionId)}/attachments/${attachments[0]?.id}`;
    const file = {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: `[report \\[1\\].csv](${url})` },
    };
    const reply = {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "FILES-DONE" },
    };
    expect(live).toMatchObject([
      {
        title: "bash: printf 'a,b' > \"report [1].csv\"",
        kind: "execute",
        status: "pending",
      },
      { status: "in_progress" },
      { status: "completed" },
      { title: `readFile: ${longName}…`, kind: "read", status: "pending" },
      { status: "in_progress" },
      { status: "failed" },
      { title: "sendFiles", kind: "other", status: "pending" },
      { status: "in_progress" },
      file,
      { status: "completed" },
      reply,
    ]);
    expect(loaded).toMatchObject([
      { sessionUpdate: "user_message_chunk" },
      file,
      reply,
    ]);
  });

  it("ends a cancelled tool call once, and keeps each Turn's activity apart", async () => {
    const { client, fixture, updates } = await acpFixture();
    const first = heldReply({
      text: "",
      toolCalls: [
        {
          name: "bash",
          arguments: { command: "sleep 20" },
          id: "cancelled-call",
        },
      ],
    });
    const second = heldReply({
      text: "",
      toolCalls: [
        {
          name: "bash",
          arguments: { command: "printf 'a,b' > next.csv" },
          id: "write-call",
        },
      ],
    });
    fixture.model.reply(
      first,
      second,
      {
        text: "",
        toolCalls: [
          {
            name: "sendFiles",
            arguments: { files: [{ path: "next.csv" }] },
            id: "send-call",
          },
        ],
      },
      "NEXT-DONE",
    );
    let sessionId = "";
    const run = withAcpClient(testApp(), {
      ...client,
      run: async (context) => {
        sessionId = await openSession(context);
        const cancelled = context.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text: "Wait." }],
        });
        await vi.waitFor(
          () => expect(updates).toContainEqual(toolStatus("in_progress")),
          { timeout: 15_000 },
        );
        await context.notify(acp.methods.agent.session.cancel, { sessionId });
        await expect(cancelled).resolves.toEqual({ stopReason: "cancelled" });
        const cancelledUpdates = updates.splice(0);
        await context.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text: "Send me the next report." }],
        });
        return { cancelledUpdates, nextUpdates: updates.splice(0) };
      },
    });
    await first.requested;
    first.release();
    await second.requested;
    second.release();
    await fixture.drain();

    const { cancelledUpdates, nextUpdates } = await run;
    expect(cancelledUpdates).toEqual([
      {
        sessionUpdate: "tool_call",
        toolCallId: "cancelled-call",
        title: "bash: sleep 20",
        kind: "execute",
        status: "pending",
      },
      toolStatus("in_progress"),
      toolStatus("failed"),
    ]);
    expect(nextUpdates).toMatchObject([
      { toolCallId: "write-call", status: "pending" },
      { toolCallId: "write-call", status: "in_progress" },
      { toolCallId: "write-call", status: "completed" },
      { toolCallId: "send-call", status: "pending" },
      { toolCallId: "send-call", status: "in_progress" },
      { sessionUpdate: "agent_message_chunk" },
      { toolCallId: "send-call", status: "completed" },
      { content: { text: "NEXT-DONE" } },
    ]);

    const [cancelledTurn, nextTurn] = await promptMessageIds(
      fixture,
      sessionId,
    );
    await expect(replayPrompt(sessionId, cancelledTurn)).resolves.toEqual(
      cancelledUpdates,
    );
    await expect(replayPrompt(sessionId, nextTurn)).resolves.toEqual(
      nextUpdates,
    );
  });

  it("gives the model the images of a prompt and sends them back on load", async () => {
    const { client, fixture, updates } = await acpFixture();
    const reply = heldReply("IMAGE-DONE");
    const imageOnlyReply = heldReply("IMAGE-ONLY-DONE");
    fixture.model.reply(reply, imageOnlyReply);
    const run = withAcpClient(testApp(), {
      ...client,
      run: async (context) => {
        const sessionId = await openSession(context);
        await context.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [
            { type: "text", text: "Read this." },
            { type: "image", data: DOT_PNG, mimeType: "image/jpeg" },
          ],
        });
        await context.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [
            { type: "text", text: "" },
            { type: "image", data: DOT_PNG, mimeType: "image/png" },
          ],
        });
        const load = async (count: number) => {
          updates.length = 0;
          await context.request(acp.methods.agent.session.load, {
            ...newSession,
            sessionId,
          });
          await vi.waitFor(() => expect(updates).toHaveLength(count));
          return [...updates];
        };
        const stored = await load(5);
        const storageDown = vi
          .spyOn(fixture.attachmentStorage, "get")
          .mockRejectedValue(new Error("Storage is down"));
        const unreadable = await load(5);
        storageDown.mockRestore();
        await requestAttachmentDeletion(testApp().sql, [sessionId], Date.now());
        return { expired: await load(5), sessionId, stored, unreadable };
      },
    });
    await reply.requested;
    reply.release();
    await imageOnlyReply.requested;
    imageOnlyReply.release();
    await fixture.drain();
    const { expired, sessionId, stored, unreadable } = await run;

    expect(JSON.stringify(fixture.model.agentPrompts())).toContain(
      `"media_type":"image/png","data":"${DOT_PNG}"`,
    );
    const image = {
      sessionUpdate: "user_message_chunk",
      content: { type: "image", data: DOT_PNG, mimeType: "image/png" },
    };
    expect(stored).toMatchObject([
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "Read this." },
      },
      image,
      { content: { text: "IMAGE-DONE" } },
      image,
      { content: { text: "IMAGE-ONLY-DONE" } },
    ]);
    expect(unreadable).toEqual(expired);
    const link = {
      content: {
        text: expect.stringContaining(
          `\n\n[image-1.png](${ORIGIN}/api/threads/${encodeURIComponent(sessionId)}/attachments/`,
        ),
      },
    };
    expect(expired).toMatchObject([
      { content: { text: "Read this." } },
      link,
      { content: { text: "IMAGE-DONE" } },
      link,
      { content: { text: "IMAGE-ONLY-DONE" } },
    ]);
  });
});
