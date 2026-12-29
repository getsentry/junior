import { setTimeout as sleep } from "node:timers/promises";
import * as acp from "@agentclientprotocol/sdk";
import { eq } from "drizzle-orm";
import { Hono } from "hono";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import * as z from "zod";
import { juniorInboxItems } from "@/db/schema/inbox-items";
import { heldReply, messageTexts } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { createAcpBridge } from "@/cli/acp-bridge/bridge";
import { createFileAcpConnectionStore } from "@/cli/acp-bridge/connection-store";
import { attachClient, cuttableFetch } from "../fixtures/acp-bridge";
import {
  ACP_TEST_URL,
  openAuthenticatedAcpConnection,
  readAcpSseMessage,
  withAcpClient,
  withRawAcpConnection,
} from "../fixtures/acp-http";
import {
  createEngineFixture,
  OTHER_WEB_VIEWER_EMAIL,
} from "../fixtures/engine";
import { evalOAuthPlugin } from "../fixtures/eval-oauth-plugin";
import {
  juniorThreadParticipants,
  juniorThreads,
  juniorUsers,
} from "@/db/schema";
import { deferred } from "../fixtures/thread-work";

const testApp = useAppContext();
const VIEWER = "alice@example.com";
const ORIGIN = new URL(ACP_TEST_URL).origin;
const NEXT_MESSAGE_QUEUED_MS = 500;

const replayedChunkSchema = z.object({
  update: z.object({
    content: z.object({ text: z.string() }).optional(),
  }),
});

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function acpFixture(
  options: Omit<Parameters<typeof createEngineFixture>[0], "dashboardUrl"> = {},
) {
  const fixture = await createEngineFixture({
    ...options,
    dashboardUrl: ORIGIN,
  });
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

async function openRawSession(
  client: Awaited<ReturnType<typeof acpFixture>>["client"],
  sessionId: string,
) {
  const { connectionId, cookie } = await openAuthenticatedAcpConnection(
    testApp(),
    client,
  );
  const headers = {
    "Acp-Connection-Id": connectionId,
    "Acp-Session-Id": sessionId,
    Cookie: cookie,
  };
  return {
    openStream: async () => {
      const stream = await client.app.fetch(
        new Request(ACP_TEST_URL, {
          headers: { ...headers, Accept: "text/event-stream" },
        }),
      );
      const reader = stream.body?.getReader();
      if (!reader) throw new Error("ACP session stream returned no body");
      const buffer = { value: "" };
      return {
        cut: () => reader.cancel(),
        read: () => readAcpSseMessage(reader, buffer),
      };
    },
    post: async (method: string, params: Record<string, unknown>) => {
      const response = await client.app.fetch(
        new Request(ACP_TEST_URL, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: method,
            method,
            params: { ...params, sessionId },
          }),
        }),
      );
      expect(response.status).toBe(202);
    },
  };
}

async function bridgeStream(
  fetch: typeof globalThis.fetch,
): Promise<acp.Stream> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "jacp-"));
  const bridge = createAcpBridge({
    fetch,
    log: () => undefined,
    signIn: () => Promise.reject(new Error("The bridge opened a browser")),
    store: createFileAcpConnectionStore(path.join(dir, "connection.json")),
    streamRetry: { delayMs: 10, maxWaitMs: 2_000 },
    url: ACP_TEST_URL,
  });
  const client = attachClient(bridge);
  onTestFinished(async () => {
    client.end();
    await client.attached;
    bridge.close();
    await fs.rm(dir, { force: true, recursive: true });
  });
  return acp.ndJsonStream(client.input, client.output);
}

async function signInFixture(
  answer: string | ReturnType<typeof heldReply> = "ACP-DONE",
) {
  vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
  vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
  vi.stubEnv("GOOGLE_CLIENT_ID", "google-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-secret");
  const fixture = await acpFixture({ plugins: [evalOAuthPlugin] });
  fixture.fixture.model.reply(
    {
      text: "",
      toolCalls: [{ name: "evalOauth_issues", arguments: {} }],
    },
    answer,
  );
  return fixture;
}

const READS_PER_SIGN_IN_POLL = 2;

async function reconnectSession(
  fixture: Fixture,
  connection: ReturnType<typeof cuttableFetch>,
): Promise<void> {
  await signInPolls(fixture);
  const opened = connection.opened("session");
  expect(connection.cut("session")).toBe(1);
  await vi.waitFor(() => {
    expect(connection.opened("session")).toBe(opened + 1);
  });
  await signInPolls(fixture);
}

async function signInPolls(fixture: Fixture): Promise<void> {
  const reads = vi.spyOn(fixture.state, "getList");
  await vi.waitFor(
    () => {
      expect(
        reads.mock.calls.filter(
          ([key]) =>
            key.startsWith("junior:web_authorization:") &&
            key.endsWith(":providers"),
        ).length,
      ).toBeGreaterThanOrEqual(3 * READS_PER_SIGN_IN_POLL);
    },
    { timeout: 20_000 },
  );
  reads.mockRestore();
}

const sessionSchema = z.object({ sessionId: z.string() });
const newSession = { cwd: "/client/workspace", mcpServers: [] };

async function openSession(context: acp.ClientContext): Promise<string> {
  await context.request(acp.methods.agent.initialize, {
    protocolVersion: acp.PROTOCOL_VERSION,
    clientCapabilities: { elicitation: { url: {} } },
  });
  await context.request(acp.methods.agent.authenticate, { methodId: "junior" });
  return sessionSchema.parse(
    await context.request(acp.methods.agent.session.new, newSession),
  ).sessionId;
}

async function promptInNewSession(
  context: acp.ClientContext,
  onSession: (sessionId: string) => void,
) {
  const sessionId = await openSession(context);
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

    it("saves no Thread for a session that gets no prompt", async () => {
      const { fixture, client } = await acpFixture();
      const sessionId = await withAcpClient(testApp(), {
        ...client,
        run: async (context) => {
          const sessionId = await openSession(context);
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

    it("lists, renames and resumes a session, and keeps it from other people", async () => {
      const { fixture, client } = await acpFixture();
      const step = heldReply("ACP-DONE");
      fixture.model.reply(step);
      const updates: acp.SessionUpdate[] = [];
      const titles = () =>
        updates.flatMap((update) =>
          update.sessionUpdate === "session_info_update" ? [update.title] : [],
        );
      const { list, resume, setTitle } = acp.methods.agent.session;
      const run = withAcpClient(testApp(), {
        ...client,
        onUpdate: (update) => updates.push(update),
        run: async (context) => {
          const sessionId = await openSession(context);
          await context.request(acp.methods.agent.session.prompt, {
            sessionId,
            prompt: [{ type: "text", text: "ACP-PROMPT" }],
          });
          await fixture.drain();
          await vi.waitFor(() => expect(titles()).toHaveLength(1), {
            timeout: 10_000,
          });
          const generated = await context.request(list, {});
          const renamed = await context.request(setTitle, {
            sessionId,
            title: "  Fix the \n login ",
          });
          updates.length = 0;
          const resumed = await context.request(resume, {
            cwd: "/client/workspace",
            sessionId,
          });
          expect(updates).toEqual([]);
          const listed = await context.request(list, { cwd: "/work" });
          const noSuchDay = JSON.stringify({
            at: "2026-02-31T00:00:00.000000Z",
            threadId: sessionId,
          });
          for (const cursor of [
            "invalid",
            Buffer.from(noSuchDay).toString("base64url"),
          ]) {
            await expect(
              context.request(list, { cursor }),
            ).rejects.toMatchObject({ code: -32602 });
          }
          await expect(
            context.request(setTitle, { sessionId, title: " " }),
          ).rejects.toMatchObject({ code: -32602 });
          return { generated, listed, renamed, resumed, sessionId };
        },
      });
      await step.requested;
      step.release();
      await fixture.drain();
      const result = await run;

      expect(result.generated.sessions).toEqual([
        {
          cwd: "/",
          sessionId: result.sessionId,
          title: expect.any(String),
          updatedAt: expect.any(String),
        },
      ]);
      expect(result.renamed).toEqual({ title: "Fix the login" });
      expect(result.resumed).toMatchObject({
        configOptions: [{ id: "model" }],
      });
      expect(result.listed.sessions).toMatchObject([
        { cwd: "/work", sessionId: result.sessionId, title: "Fix the login" },
      ]);

      await withAcpClient(testApp(), {
        ...client,
        email: OTHER_WEB_VIEWER_EMAIL,
        run: async (context) => {
          await openSession(context);
          await expect(context.request(list, {})).resolves.toEqual({
            sessions: [],
          });
          for (const denied of [
            context.request(resume, {
              cwd: "/client/workspace",
              sessionId: result.sessionId,
            }),
            context.request(setTitle, {
              sessionId: result.sessionId,
              title: "Taken",
            }),
          ]) {
            await expect(denied).rejects.toMatchObject({ code: -32002 });
          }
        },
      });
    });

    it("sends the generated title after a reconnect when the stream was cut before it", async () => {
      const { fixture, client } = await acpFixture();
      const step = heldReply("ACP-DONE");
      fixture.model.reply(step);
      const sessionId = await withAcpClient(testApp(), {
        ...client,
        run: openSession,
      });
      const { openStream, post } = await openRawSession(client, sessionId);
      const cut = await openStream();
      await post(acp.methods.agent.session.prompt, {
        prompt: [{ type: "text", text: "ACP-PROMPT" }],
      });
      await step.requested;
      await cut.cut();
      step.release();
      await fixture.drain();

      const reopened = await openStream();
      const messages: acp.AnyMessage[] = [];
      do {
        messages.push(await reopened.read());
      } while (!JSON.stringify(messages).includes("session_info_update"));
      await reopened.cut();
    });

    it("ends a former participant's access to a private session", async () => {
      const { fixture, client } = await acpFixture();
      const step = heldReply("ACP-DONE");
      fixture.model.reply(step);
      let sessionId = "";
      const run = withAcpClient(testApp(), {
        ...client,
        run: async (context) => {
          await promptInNewSession(context, (id) => {
            sessionId = id;
          });
          await fixture.dashboardRequest(
            VIEWER,
            `/api/threads/${encodeURIComponent(sessionId)}/participants/me`,
            { method: "DELETE" },
          );
          const { list, load, resume, setTitle } = acp.methods.agent.session;
          await expect(context.request(list, {})).resolves.toEqual({
            sessions: [],
          });
          for (const denied of [
            context.request(load, { ...newSession, sessionId }),
            context.request(resume, { ...newSession, sessionId }),
            context.request(setTitle, { sessionId, title: "Taken" }),
          ]) {
            await expect(denied).rejects.toMatchObject({ code: -32002 });
          }
        },
      });
      await step.requested;
      step.release();
      await fixture.drain();
      await run;
    });

    it("pages through more sessions than one page holds", async () => {
      const { client } = await acpFixture();
      const threadIds = Array.from(
        { length: 51 },
        (_, index) => `local:acp:${index.toString(16).padStart(32, "0")}`,
      );
      const at = new Date("2026-01-01T00:00:00.123Z");
      const db = testApp().sql.db();
      const pages = await withAcpClient(testApp(), {
        ...client,
        run: async (context) => {
          await openSession(context);
          const [user] = await db
            .select({ id: juniorUsers.id })
            .from(juniorUsers)
            .where(eq(juniorUsers.primaryEmail, VIEWER));
          if (!user) throw new Error("The ACP viewer has no User");
          await db.insert(juniorThreads).values(
            threadIds.map((threadId) => ({
              createdAt: at,
              kind: "thread" as const,
              lastActivityAt: at,
              rootThreadId: threadId,
              threadId,
              updatedAt: at,
              visibility: "private" as const,
            })),
          );
          await db.insert(juniorThreadParticipants).values(
            threadIds.map((rootThreadId) => ({
              lastMessageAt: at,
              rootThreadId,
              userId: user.id,
            })),
          );
          const list = acp.methods.agent.session.list;
          const first = await context.request(list, {});
          const second = await context.request(list, {
            cursor: first.nextCursor ?? null,
          });
          return [first, second];
        },
      });

      expect(pages.map(({ sessions }) => sessions.length)).toEqual([50, 1]);
      expect(pages[1]?.nextCursor).toBeUndefined();
      expect(
        pages.flatMap(({ sessions }) =>
          sessions.map(({ sessionId }) => sessionId),
        ),
      ).toEqual(threadIds);
    });

    it.each([2, 6])("finishes a replay cut after %i of 7", async (read) => {
      const { fixture, client } = await acpFixture();
      const sessionId = await withAcpClient(testApp(), {
        ...client,
        run: async (context) => {
          const sessionId = await openSession(context);
          for (const turn of ["ONE", "TWO", "THREE"]) {
            const step = heldReply(`REPLY-${turn}`);
            fixture.model.reply(step);
            const prompt = context.request(acp.methods.agent.session.prompt, {
              sessionId,
              prompt: [{ type: "text", text: `PROMPT-${turn}` }],
            });
            await step.requested;
            step.release();
            await fixture.drain();
            await prompt;
          }
          return sessionId;
        },
      });
      const { openStream, post } = await openRawSession(client, sessionId);
      const load = acp.methods.agent.session.load;
      await post(load, newSession);

      const messages: acp.AnyMessage[] = [];
      const first = await openStream();
      for (let count = 0; count < read; count += 1) {
        messages.push(await first.read());
      }
      await sleep(NEXT_MESSAGE_QUEUED_MS);
      await first.cut();
      const second = await openStream();
      let last: acp.AnyMessage;
      do {
        last = await second.read();
        messages.push(last);
      } while ("method" in last);
      await second.cut();

      expect(last).toMatchObject({ id: load, result: {} });
      const replayed = messages.flatMap((message) =>
        "method" in message
          ? (replayedChunkSchema.parse(message.params).update.content?.text ??
            [])
          : [],
      );
      expect([...new Set(replayed)]).toEqual([
        "PROMPT-ONE",
        "REPLY-ONE",
        "PROMPT-TWO",
        "REPLY-TWO",
        "PROMPT-THREE",
        "REPLY-THREE",
      ]);
      expect(replayed.length).toBeLessThanOrEqual(7);
    });

    it("does not repeat a message's text when the stream is cut at its image", async () => {
      const { fixture, client } = await acpFixture();
      const step = heldReply("IMAGE-REPLY");
      fixture.model.reply(step);
      const sessionId = await withAcpClient(testApp(), {
        ...client,
        run: async (context) => {
          const sessionId = await openSession(context);
          const prompt = context.request(acp.methods.agent.session.prompt, {
            sessionId,
            prompt: [
              { type: "text", text: "IMAGE-PROMPT" },
              { type: "image", data: btoa("GIF89a"), mimeType: "image/gif" },
            ],
          });
          await step.requested;
          step.release();
          await fixture.drain();
          await prompt;
          return sessionId;
        },
      });
      const { openStream, post } = await openRawSession(client, sessionId);
      const load = acp.methods.agent.session.load;
      await post(load, newSession);

      const first = await openStream();
      while (!JSON.stringify(await first.read()).includes("IMAGE-PROMPT"));
      await sleep(NEXT_MESSAGE_QUEUED_MS);
      await first.cut();
      const second = await openStream();
      const messages: acp.AnyMessage[] = [];
      do {
        messages.push(await second.read());
      } while (!JSON.stringify(messages).includes(`"id":"${load}"`));
      await second.cut();

      const resumed = JSON.stringify(messages);
      expect(resumed).not.toContain("IMAGE-PROMPT");
      expect(resumed).toContain('"type":"image"');
      expect(resumed).toContain("IMAGE-REPLY");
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

  describe("turn-lifecycle:acp-sign-in-wait", () => {
    it.each(["http", "stdio bridge", "reconnected stdio bridge"])(
      "asks the client once to connect an account while the prompt waits for the sign-in, and finishes the prompt after it (%s)",
      async (transport) => {
        const { fixture, client } = await signInFixture();
        const updates: acp.SessionUpdate[] = [];
        const completed: string[] = [];
        const asked: acp.CreateElicitationRequest[] = [];
        const signIn = deferred<acp.CreateElicitationRequest>();
        const connection = cuttableFetch(client.app);
        const stream =
          transport === "http"
            ? undefined
            : await bridgeStream(connection.fetch);
        const run = withAcpClient(testApp(), {
          ...client,
          ...(stream ? { stream } : undefined),
          onSignIn: async (params) => {
            asked.push(params);
            signIn.resolve(params);
            return { action: "accept" };
          },
          onSignInComplete: (elicitationId) => completed.push(elicitationId),
          onUpdate: (update) => updates.push(update),
          run: (context) => promptInNewSession(context, () => undefined),
        });

        const params = await signIn.promise;
        expect(params).toMatchObject({
          message: "Connect your Eval OAuth account",
          mode: "url",
          url: expect.stringContaining("/_junior/connect/"),
        });
        const { elicitationId, url } = z
          .object({ elicitationId: z.string(), url: z.string() })
          .parse(params);
        if (transport === "reconnected stdio bridge") {
          await reconnectSession(fixture, connection);
        }
        expect(completed).not.toContain(elicitationId);
        await fixture.approve(url);
        await fixture.drain();

        await expect(run).resolves.toEqual({ stopReason: "end_turn" });
        expect(asked).toHaveLength(1);
        expect(completed.filter((id) => id === elicitationId)).toHaveLength(1);
        expect(
          updates.flatMap((update) =>
            update.sessionUpdate === "agent_message_chunk" &&
            update.content.type === "text"
              ? [update.content.text]
              : [],
          ),
        ).toEqual([
          expect.stringMatching(
            /^Connect your Eval OAuth account to continue\./,
          ),
          "ACP-DONE",
        ]);
      },
    );

    it.each(["http", "stdio bridge"])(
      "stops the prompt when the person declines the sign-in (%s)",
      async (transport) => {
        const { client } = await signInFixture();
        const stream =
          transport === "http"
            ? undefined
            : await bridgeStream(cuttableFetch(client.app).fetch);
        const run = withAcpClient(testApp(), {
          ...client,
          ...(stream ? { stream } : undefined),
          onSignIn: async () => ({ action: "decline" }),
          run: (context) => promptInNewSession(context, () => undefined),
        });

        await expect(run).resolves.toEqual({ stopReason: "cancelled" });
      },
    );

    it("keeps the prompt when the client dismisses the request after the sign-in", async () => {
      const answer = heldReply("ACP-DONE");
      const { fixture, client } = await signInFixture(answer);
      const signIn = deferred<acp.CreateElicitationRequest>();
      const dismissal = deferred<acp.CreateElicitationResponse>();
      const dismissed = deferred<number>();
      const { fetch } = cuttableFetch(client.app, (message, status) => {
        if ("result" in message && String(message.id).startsWith("sign-in:"))
          dismissed.resolve(status);
      });
      const run = withAcpClient(testApp(), {
        ...client,
        fetch,
        onSignIn: async (params) => {
          signIn.resolve(params);
          return await dismissal.promise;
        },
        run: (context) => promptInNewSession(context, () => undefined),
      });
      const { url } = z.object({ url: z.string() }).parse(await signIn.promise);
      await fixture.approve(url);
      await answer.requested;
      dismissal.resolve({ action: "cancel" });
      await expect(dismissed.promise).resolves.toBe(202);
      answer.release();
      await fixture.drain();

      await expect(run).resolves.toEqual({ stopReason: "end_turn" });
    });
  });

  describe("turn-lifecycle:acp-waits-for-turn-end", () => {
    it("streams a later prompt until its own Turn ends, not the one before", async () => {
      const { fixture, client } = await acpFixture();
      const second = heldReply({
        text: "",
        toolCalls: [{ name: "systemTime", arguments: {} }],
      });
      const secondAnswer = heldReply(
        "SECOND-DONE: ![](/tmp/plot.png), [![chart](/tmp/chart.png)](/tmp/chart.png), [![logo](/tmp/logo.png)](https://example.com), [`sum.sh`](/vercel/sandbox/sum.sh), [out](file:///tmp/out), and [log](attachment:1), not `[a](/tmp/a)`, [cart.ts](/Users/ana/cart.ts), [win.ts](C:/ana/win.ts), or [docs](https://example.com/docs)",
      );
      fixture.model.reply("FIRST-DONE", second, secondAnswer);
      const updates: acp.SessionUpdate[] = [];
      let ended = false;
      const run = withAcpClient(testApp(), {
        ...client,
        onUpdate: (update) => {
          if (update.sessionUpdate === "agent_message_chunk") {
            updates.push(update);
          }
        },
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
          content: {
            type: "text",
            text: "SECOND-DONE: plot.png, chart, [logo](https://example.com), `sum.sh`, out, and log, not `[a](/tmp/a)`, [cart.ts](/Users/ana/cart.ts), [win.ts](C:/ana/win.ts), or [docs](https://example.com/docs)",
          },
        }),
      ]);
      const prompt = fixture.model.agentPrompts().at(-1);
      if (!prompt) throw new Error("The second Turn sent no prompt");
      expect(
        messageTexts(prompt).filter((text) => text.includes("- acp.client:")),
      ).toHaveLength(1);
    });

    it("sends a Turn's open questions as messages, live and on load, and takes the next prompt as the answer", async () => {
      const { fixture, client } = await acpFixture();
      const ask = heldReply({
        text: "",
        toolCalls: [
          {
            name: "askUserQuestion",
            arguments: {
              questions: [
                {
                  question: "Which database?",
                  header: "Database",
                  options: [
                    {
                      label: "Postgres (Recommended)",
                      description:
                        "Already runs here, see [the config](/vercel/sandbox/db.yml).",
                    },
                    { label: "MySQL", description: "Needs a new server." },
                  ],
                },
                {
                  question: "Which regions?",
                  header: "Regions",
                  multiSelect: true,
                  options: [
                    { label: "US", description: "Most users." },
                    { label: "EU", description: "Data stays in the EU." },
                  ],
                },
              ],
            },
          },
        ],
      });
      const answer = heldReply("ANSWER-DONE");
      fixture.model.reply(
        ask,
        { text: "", toolCalls: [{ name: "noReply", arguments: {} }] },
        answer,
      );
      const match = fixture.model.decideHeld({ item_0: "answers" });
      const question = [
        "Which database?",
        "",
        "- Postgres (recommended): Already runs here, see the config.",
        "- MySQL: Needs a new server.",
        "",
        "Which regions? (Choose one or more.)",
        "",
        "- US: Most users.",
        "- EU: Data stays in the EU.",
      ].join("\n");
      const texts: string[] = [];
      const asked = deferred<string[]>();
      const answerNow = deferred<void>();
      const answered = deferred<string[]>();
      const run = withAcpClient(testApp(), {
        ...client,
        onUpdate: (update) => {
          if (
            (update.sessionUpdate === "agent_message_chunk" ||
              update.sessionUpdate === "user_message_chunk") &&
            update.content.type === "text"
          )
            texts.push(update.content.text);
        },
        run: async (context) => {
          let sessionId = "";
          await promptInNewSession(context, (id) => {
            sessionId = id;
          });
          asked.resolve(texts.splice(0));
          await answerNow.promise;
          await context.request(acp.methods.agent.session.prompt, {
            sessionId,
            prompt: [{ type: "text", text: "Postgres, in the US" }],
          });
          answered.resolve(texts.splice(0));
          await context.request(acp.methods.agent.session.load, {
            ...newSession,
            sessionId,
          });
          await vi.waitFor(() => {
            expect(texts).toContain("ANSWER-DONE");
          });
          return texts;
        },
      });
      await ask.requested;
      ask.release();
      await fixture.drain();
      expect(await asked.promise).toEqual([question]);
      answerNow.resolve();
      await match.requested;
      await answer.requested;
      answer.release();
      expect(await answered.promise).toEqual(["ANSWER-DONE"]);
      match.release();
      await fixture.drain();

      expect(await run).toEqual([
        "ACP-PROMPT",
        question,
        "Postgres, in the US",
        "ANSWER-DONE",
      ]);
      expect(
        await testApp()
          .sql.db()
          .select({ status: juniorInboxItems.status })
          .from(juniorInboxItems),
      ).toEqual([{ status: "done" }]);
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
