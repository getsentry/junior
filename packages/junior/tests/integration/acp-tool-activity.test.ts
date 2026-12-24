import * as acp from "@agentclientprotocol/sdk";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { requestAttachmentDeletion } from "@/chat/attachments/store";
import { ACP_TEST_URL, withAcpClient } from "../fixtures/acp-http";
import { heldReply } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";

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
  return {
    client: { app, email: "alice@example.com", state: fixture.state },
    fixture,
  };
}

async function openSession(context: acp.ClientContext): Promise<string> {
  await context.request(acp.methods.agent.initialize, {
    protocolVersion: acp.PROTOCOL_VERSION,
    clientCapabilities: { elicitation: { url: {} } },
  });
  await context.request(acp.methods.agent.authenticate, { methodId: "junior" });
  return z
    .object({ sessionId: z.string() })
    .parse(await context.request(acp.methods.agent.session.new, newSession))
    .sessionId;
}

describe("ACP tool activity", { timeout: 60_000 }, () => {
  it("streams tool activity and delivered files, and shows the files again on load", async () => {
    const { client, fixture } = await acpFixture();
    const first = heldReply({
      text: "",
      toolCalls: [
        {
          name: "bash",
          arguments: { command: "printf 'a,b' > \"report [1].csv\"" },
        },
      ],
    });
    fixture.model.reply(
      first,
      {
        text: "",
        toolCalls: [{ name: "readFile", arguments: { path: "missing.txt" } }],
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
    const updates: acp.SessionUpdate[] = [];
    let sessionId = "";
    const run = withAcpClient(testApp(), {
      ...client,
      onUpdate: (update) => {
        if (update.sessionUpdate !== "session_info_update") {
          updates.push(update);
        }
      },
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
      { title: "readFile: missing.txt", kind: "read", status: "pending" },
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

  it("ends a running tool call when the client cancels the prompt", async () => {
    const { client, fixture } = await acpFixture();
    const first = heldReply({
      text: "",
      toolCalls: [{ name: "bash", arguments: { command: "sleep 20" } }],
    });
    fixture.model.reply(first);
    const statuses: unknown[] = [];
    const run = withAcpClient(testApp(), {
      ...client,
      onUpdate: (update) => {
        if ("status" in update) statuses.push(update.status);
      },
      run: async (context) => {
        const sessionId = await openSession(context);
        const prompt = context.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [{ type: "text", text: "Wait." }],
        });
        await vi.waitFor(() => expect(statuses).toContain("in_progress"), {
          timeout: 15_000,
        });
        await context.notify(acp.methods.agent.session.cancel, { sessionId });
        return await prompt;
      },
    });
    await first.requested;
    first.release();
    await fixture.drain();

    await expect(run).resolves.toEqual({ stopReason: "cancelled" });
    expect(statuses).toEqual(["pending", "in_progress", "failed"]);
  });

  it("gives the model the images of a prompt and sends them back on load", async () => {
    const { client, fixture } = await acpFixture();
    const reply = heldReply("IMAGE-DONE");
    fixture.model.reply(reply);
    const updates: acp.SessionUpdate[] = [];
    const run = withAcpClient(testApp(), {
      ...client,
      onUpdate: (update) => {
        if (update.sessionUpdate !== "session_info_update")
          updates.push(update);
      },
      run: async (context) => {
        const sessionId = await openSession(context);
        await context.request(acp.methods.agent.session.prompt, {
          sessionId,
          prompt: [
            { type: "text", text: "Read this." },
            { type: "image", data: DOT_PNG, mimeType: "image/jpeg" },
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
        const stored = await load(3);
        await requestAttachmentDeletion(testApp().sql, [sessionId], Date.now());
        return { expired: await load(2), sessionId, stored };
      },
    });
    await reply.requested;
    reply.release();
    await fixture.drain();
    const { expired, sessionId, stored } = await run;

    expect(JSON.stringify(fixture.model.agentPrompts())).toContain(
      `"media_type":"image/png","data":"${DOT_PNG}"`,
    );
    expect(stored).toMatchObject([
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "Read this." },
      },
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "image", data: DOT_PNG, mimeType: "image/png" },
      },
      { content: { text: "IMAGE-DONE" } },
    ]);
    expect(expired).toMatchObject([
      {
        content: {
          text: expect.stringContaining(
            `Read this.\n\n[image-1.png](${ORIGIN}/api/threads/${encodeURIComponent(sessionId)}/attachments/`,
          ),
        },
      },
      { content: { text: "IMAGE-DONE" } },
    ]);
  });
});
