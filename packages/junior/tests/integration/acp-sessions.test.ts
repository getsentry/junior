import * as acp from "@agentclientprotocol/sdk";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { heldReply, messageTexts } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import {
  ACP_TEST_URL,
  withAcpClient,
  withRawAcpConnection,
} from "../fixtures/acp-http";
import {
  createEngineFixture,
  OTHER_WEB_VIEWER_EMAIL,
} from "../fixtures/engine";

const testApp = useAppContext();
const VIEWER = "alice@example.com";
const ORIGIN = new URL(ACP_TEST_URL).origin;

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function acpFixture() {
  const fixture = await createEngineFixture({ dashboardUrl: ORIGIN });
  const app = new Hono();
  app.all("*", async (context) => {
    const request = context.req.raw;
    return await fixture.request(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.body ? await request.arrayBuffer() : undefined,
    });
  });
  return { fixture, client: { app, email: VIEWER, state: fixture.state } };
}

const sessionSchema = z.object({ sessionId: z.string() });
const newSession = { cwd: "/client/workspace", mcpServers: [] };

async function promptInNewSession(
  context: acp.ClientContext,
  onSession: (sessionId: string) => void,
) {
  await context.request(acp.methods.agent.initialize, {
    protocolVersion: acp.PROTOCOL_VERSION,
    clientCapabilities: { elicitation: { url: {} } },
  });
  await context.request(acp.methods.agent.authenticate, { methodId: "junior" });
  const { sessionId } = sessionSchema.parse(
    await context.request(acp.methods.agent.session.new, newSession),
  );
  onSession(sessionId);
  return await context.request(acp.methods.agent.session.prompt, {
    sessionId,
    prompt: [{ type: "text", text: "ACP-PROMPT" }],
  });
}

async function transcript(fixture: Fixture, threadId: string) {
  return (await fixture.events(threadId)).flatMap((event) =>
    event.type === "message"
      ? [`${String(event.payload["role"])}: ${String(event.payload["text"])}`]
      : event.type === "turn_completed" || event.type === "turn_failed"
        ? [event.type]
        : [],
  );
}

describe("ACP sessions", { timeout: 60_000 }, () => {
  describe("intake:acp-session-and-prompt", () => {
    it("runs a prompt as the person's input in their private Conversation", async () => {
      const { fixture, client } = await acpFixture();
      const step = heldReply("ACP-DONE");
      fixture.model.reply(step);
      const updates: acp.SessionUpdate[] = [];
      let sessionId = "";
      const run = withAcpClient(testApp(), {
        ...client,
        onUpdate: (update) => updates.push(update),
        run: (context) =>
          promptInNewSession(context, (id) => {
            sessionId = id;
          }),
      });
      await step.requested;
      step.release();
      await fixture.drain();

      await expect(run).resolves.toEqual({ stopReason: "end_turn" });
      expect(updates).toEqual([
        expect.objectContaining({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "ACP-DONE" },
        }),
      ]);
      expect(
        messageTexts(fixture.model.agentPrompts()[0]!).filter((text) =>
          text.includes("ACP-PROMPT"),
        ),
      ).toHaveLength(1);
      expect(await transcript(fixture, sessionId)).toEqual([
        "user: ACP-PROMPT",
        "assistant: ACP-DONE",
        "turn_completed",
      ]);
      const [prompt] = await fixture.events(sessionId);
      expect(prompt?.payload["meta"]).toMatchObject({
        author: { email: VIEWER },
        source: "web",
      });
      const path = `/api/threads/${encodeURIComponent(sessionId)}`;
      const detail = async (email: string) =>
        (await (await fixture.dashboardRequest(email, path)).json()) as {
          visibility: unknown;
          isParticipant: unknown;
          events: Array<{ data: Record<string, unknown> }>;
        };
      expect(await detail(VIEWER)).toMatchObject({
        visibility: "private",
        isParticipant: true,
        participants: [{ email: VIEWER }],
      });
      const other = await detail(OTHER_WEB_VIEWER_EMAIL);
      expect(other.isParticipant).toBe(false);
      expect(other.events[0]?.data).toMatchObject({ redacted: true });
    });

    it("saves no Conversation for a session that gets no prompt", async () => {
      const { fixture, client } = await acpFixture();
      const sessionId = await withAcpClient(testApp(), {
        ...client,
        run: async (context) => {
          await context.request(acp.methods.agent.initialize, {
            protocolVersion: acp.PROTOCOL_VERSION,
            clientCapabilities: { elicitation: { url: {} } },
          });
          await context.request(acp.methods.agent.authenticate, {
            methodId: "junior",
          });
          const { sessionId } = sessionSchema.parse(
            await context.request(acp.methods.agent.session.new, newSession),
          );
          await context.request(acp.methods.agent.session.load, {
            ...newSession,
            sessionId,
          });
          await context.notify(acp.methods.agent.session.cancel, {
            sessionId,
          });
          return sessionId;
        },
      });
      await fixture.drain();

      await expect(
        fixture.dashboardRequest(
          VIEWER,
          `/api/threads/${encodeURIComponent(sessionId)}`,
        ),
      ).rejects.toThrow("returned 404");
    });

    it("runs no second Turn for an exact retry of a finished prompt", async () => {
      const { fixture, client } = await acpFixture();
      const step = heldReply("ACP-DONE");
      fixture.model.reply(step);
      let sessionId = "";
      const run = withRawAcpConnection(testApp(), {
        ...client,
        run: async (request) => {
          await request(0, acp.methods.agent.initialize, {
            protocolVersion: acp.PROTOCOL_VERSION,
            clientCapabilities: { elicitation: { url: {} } },
          });
          await request("auth", acp.methods.agent.authenticate, {
            methodId: "junior",
          });
          sessionId = sessionSchema.parse(
            await request(1, acp.methods.agent.session.new, newSession),
          ).sessionId;
          const prompt = {
            sessionId,
            prompt: [{ type: "text", text: "ACP-PROMPT" }],
          };
          const first = await request(2, acp.methods.agent.session.prompt, {
            ...prompt,
          });
          const retried = await request(2, acp.methods.agent.session.prompt, {
            ...prompt,
          });
          return [first, retried];
        },
      });
      await step.requested;
      step.release();
      await fixture.drain();

      await expect(run).resolves.toEqual([
        { stopReason: "end_turn" },
        { stopReason: "end_turn" },
      ]);
      await fixture.drain();
      expect(fixture.model.agentRequests()).toBe(1);
      expect(await transcript(fixture, sessionId)).toEqual([
        "user: ACP-PROMPT",
        "assistant: ACP-DONE",
        "turn_completed",
      ]);
    });
  });

  describe("turn-lifecycle:acp-waits-for-turn-end", () => {
    it("streams a later prompt until its own Turn ends, not the one before", async () => {
      const { fixture, client } = await acpFixture();
      const second = heldReply({
        text: "",
        toolCalls: [{ name: "systemTime", arguments: {} }],
      });
      const secondAnswer = heldReply("SECOND-DONE");
      fixture.model.reply("FIRST-DONE", second, secondAnswer);
      const updates: acp.SessionUpdate[] = [];
      let ended = false;
      const run = withAcpClient(testApp(), {
        ...client,
        onUpdate: (update) => updates.push(update),
        run: async (context) => {
          let sessionId = "";
          await promptInNewSession(context, (id) => {
            sessionId = id;
          });
          updates.length = 0;
          return await context.request(acp.methods.agent.session.prompt, {
            sessionId,
            prompt: [{ type: "text", text: "ACP-AGAIN" }],
          });
        },
      }).finally(() => {
        ended = true;
      });
      await second.requested;
      second.release();
      await secondAnswer.requested;
      expect(ended).toBe(false);
      secondAnswer.release();
      await fixture.drain();

      await expect(run).resolves.toEqual({ stopReason: "end_turn" });
      expect(updates).toEqual([
        expect.objectContaining({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "SECOND-DONE" },
        }),
      ]);
    });

    it("ends a prompt whose Turn fails with one protocol error", async () => {
      const { fixture, client } = await acpFixture();
      const failure = heldReply({
        text: "",
        error: { status: 400, message: "Invalid request" },
      });
      fixture.model.reply(failure);
      let sessionId = "";
      const run = withAcpClient(testApp(), {
        ...client,
        run: (context) =>
          promptInNewSession(context, (id) => {
            sessionId = id;
          }),
      });
      const outcome = run.then(
        () => "resolved",
        (error: unknown) => error,
      );
      await failure.requested;
      failure.release();
      await fixture.drain();

      expect(await outcome).toMatchObject({ code: -32603 });
      expect(await transcript(fixture, sessionId)).toEqual([
        "user: ACP-PROMPT",
        expect.stringMatching(/^assistant: .*rejected this request/),
        "turn_failed",
      ]);
    });
  });
});
