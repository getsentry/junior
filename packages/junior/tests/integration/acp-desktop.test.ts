import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as acp from "@agentclientprotocol/sdk";
import { expect, it, onTestFinished } from "vitest";
import { handleAcpAuthorizationPage } from "@/api/acp/authorization-page";
import { ACP_LOOPBACK_METHOD, acpExchangeSchema } from "@/api/acp/loopback";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import { desktopNotification } from "@/cli/acp-bridge/loopback";
import { createAcpBridge } from "@/cli/acp-bridge/bridge";
import { logoutAcp, refreshConnection } from "@/cli/acp-bridge/refresh";
import { createFileAcpConnectionStore } from "@/cli/acp-bridge/connection-store";
import {
  ACP_TEST_URL,
  appFetch,
  createAcpTestApp,
  initializeRequest,
  connectionCookie,
} from "../fixtures/acp-http";
import { createThreadFixture } from "../fixtures/thread";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

it("connects the browser account only through the initiating desktop bridge", async () => {
  const { actor } = await createThreadFixture(testApp());
  const { app, context } = await createAcpTestApp();
  const user = await resolveViewerUser(context, actor.email);
  if (!user) throw new Error("Missing test viewer");
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "acp-desktop-"));
  const store = createFileAcpConnectionStore(path.join(dir, "connection.json"));
  const logs: string[] = [];
  const other = await app.fetch(initializeRequest());
  const statuses: number[] = [];
  const bridge = createAcpBridge({
    log: (line) => logs.push(line),
    store,
    url: ACP_TEST_URL,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (request.method !== "POST") return await app.fetch(request);
      const message = await request.clone().json();
      if (message.method !== ACP_LOOPBACK_METHOD)
        return await app.fetch(request);
      const params = acpExchangeSchema.parse(message.params);
      const replay = request.clone();
      const wrong = request.clone();
      wrong.headers.set("Cookie", connectionCookie(other));
      wrong.headers.set(
        "Acp-Connection-Id",
        other.headers.get("Acp-Connection-Id") ?? "",
      );
      statuses.push((await app.fetch(wrong)).status);
      statuses.push(
        (
          await app.fetch(
            new Request(request.clone(), {
              method: "POST",
              body: JSON.stringify({
                ...message,
                params: { ...params, verifier: "A".repeat(43) },
              }),
            }),
          )
        ).status,
      );
      const result = await app.fetch(request);
      statuses.push(result.status, (await app.fetch(replay)).status);
      return result;
    },
    signIn: async () => {
      throw new Error("The client handles sign-in");
    },
  });
  const toClient = new TransformStream<acp.AnyMessage, acp.AnyMessage>();
  const toBridge = new TransformStream<acp.AnyMessage, acp.AnyMessage>();
  const attached = bridge.attach({
    readable: toBridge.readable,
    writable: toClient.writable,
  });
  const writer = toBridge.writable.getWriter();
  await writer.write(desktopNotification);
  writer.releaseLock();
  onTestFinished(async () => {
    bridge.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  let capture!: (url: string) => void;
  const browserUrl = new Promise<string>((resolve) => {
    capture = resolve;
  });
  const client = acp
    .client({ name: "desktop" })
    .onRequest(acp.methods.client.elicitation.create, async ({ params }) => {
      if (
        params.mode !== "url" ||
        typeof params.url !== "string" ||
        params.message.includes("verification code")
      ) {
        return { action: "decline" };
      }
      capture(params.url);
      return { action: "accept" };
    });
  await client.connectWith(
    { readable: toClient.readable, writable: toBridge.writable },
    async (ctx) => {
      await ctx.request(acp.methods.agent.initialize, {
        protocolVersion: acp.PROTOCOL_VERSION,
        clientCapabilities: { elicitation: { url: {} } },
      });
      const signedIn = ctx.request(acp.methods.agent.authenticate, {
        methodId: "junior",
      });
      const url = await Promise.race([
        browserUrl,
        signedIn.then(() => {
          throw new Error("Unexpected sign-in without confirmation");
        }),
      ]);
      const page = (init?: RequestInit) =>
        handleAcpAuthorizationPage({
          agentName: "Junior",
          state: context.state,
          user,
          request: new Request(url, init),
        });
      const transactionId = new URL(url).pathname.split("/").at(-1);
      expect(
        await context.state.get(`junior:acp:v1:authorization:${transactionId}`),
      ).toBeNull();
      const confirmation = await (await page()).text();
      expect(confirmation).toContain(actor.email);
      expect(confirmation).toContain("30 days");
      expect(confirmation).not.toContain('name="code"');
      const post = {
        method: "POST",
        body: new URLSearchParams({ action: "connect" }),
      };
      expect((await page(post)).status).toBe(403);
      const approved = await page({
        ...post,
        headers: { Origin: new URL(url).origin },
      });
      const html = await approved.text();
      const href = html.match(/href="([^"]+)"/)?.[1];
      if (!href) throw new Error("Missing callback link");
      const callback = new URL(href.replaceAll("&amp;", "&"));
      expect(callback.hostname).toBe("127.0.0.1");
      const invalid = new URL(callback);
      invalid.searchParams.set("state", "wrong");
      expect((await fetch(invalid)).status).toBe(400);
      expect((await fetch(callback)).status).toBe(200);
      expect((await page()).status).toBe(410);
      const clientResult = await signedIn;
      const stored = await store.load();
      if (!stored?.refreshToken) throw new Error("No local refresh credential");
      expect(JSON.stringify([clientResult, logs])).not.toContain(
        stored.refreshToken,
      );
      expect(
        (await fs.stat(path.join(dir, "connection.json"))).mode & 0o777,
      ).toBe(0o600);
      const session = await ctx.request(acp.methods.agent.session.new, {
        cwd: "/test",
        mcpServers: [],
      });
      expect(session.sessionId).toMatch(/^local:acp:/);
    },
  );
  await toBridge.writable.close();
  await attached;
  expect(statuses).toEqual([403, 403, 202, 403]);
  const stored = await store.load();
  if (!stored) throw new Error("No saved connection");
  await logoutAcp(ACP_TEST_URL, store, appFetch(app));
  expect(await store.load()).toBeUndefined();
  expect(
    await refreshConnection(
      ACP_TEST_URL,
      stored,
      appFetch(app),
      new AbortController().signal,
    ),
  ).toBeUndefined();
  const denied = await app.request(ACP_TEST_URL, {
    method: "GET",
    headers: {
      Cookie: stored.cookie,
      "Acp-Connection-Id": stored.connectionId,
      Accept: "text/event-stream",
    },
  });
  expect(denied.status).toBe(401);
  expect(logs.join(" ")).not.toMatch(/verification code|verifier|[?&]code=/);
});
