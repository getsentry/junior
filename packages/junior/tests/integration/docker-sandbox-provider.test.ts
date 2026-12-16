import type { AppContext } from "@/app/context";
import nodeHttp from "node:http";
import net from "node:net";
import tls from "node:tls";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import * as z from "zod";
import { dockerJson } from "@/chat/sandbox/docker/api";
import { createDockerSandboxProvider } from "@/chat/sandbox/docker/provider";
import { egressCaPem } from "@/chat/sandbox/docker/egress";
import { RELAY_PROXY_HOST, usesEgressRelay } from "@/chat/sandbox/docker/relay";
import { buildSandboxEgressNetworkPolicy } from "@/chat/sandbox/egress/policy";
import { createSandboxEgressCredentialToken } from "@/chat/sandbox/egress/session";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { stopSession, type SandboxSession } from "@/chat/sandbox/workspace";
import { mswServer } from "../msw/server";

const CREDENTIAL_DOMAIN = "httpbin.org";
const TRACE_DOMAIN = "postman-echo.com";
const OTHER_DOMAIN = "example.com";
const TRACE_HEADERS = {
  "sentry-trace": "0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-1",
  traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
};
const SANDBOX_TIMEOUT_MS = 10 * 60 * 1000;
const LIVE_TEST_TIMEOUT_MS = 10 * 60 * 1000;

const echoSchema = z.object({ headers: z.record(z.string(), z.string()) });

function echo({ request }: { request: Request }) {
  return HttpResponse.json({
    headers: Object.fromEntries(request.headers.entries()),
  });
}

async function curlJson(session: SandboxSession, url: string) {
  const result = await session.runCommand({
    cmd: "curl",
    args: ["-sS", "--fail-with-body", "--max-time", "30", url],
  });
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  return echoSchema.parse(JSON.parse(result.stdout)).headers;
}

async function proxyPort(
  app: AppContext,
  session: SandboxSession,
): Promise<number> {
  if (usesEgressRelay()) {
    const relay = await dockerJson<{
      Config: { Labels: Record<string, string> };
    }>(app, {
      path: `/containers/${session.sandboxId}-egress/json`,
    });
    return Number(relay.Config.Labels["dev.junior.sandbox.relay-target"]);
  }
  const rules = await session.runCommand({
    cmd: "sudo",
    args: ["iptables", "-t", "nat", "-S", "JUNIOR_EGRESS"],
  });
  return Number(/--to-destination [\d.]+:(\d+)/.exec(rules.stdout)?.[1]);
}

const PRIVATE_HOSTS = [
  "localhost",
  "127.0.0.1",
  "169.254.169.254",
  "10.0.0.1",
  "172.16.0.1",
  "192.168.0.1",
];

async function countLoopbackHits(fn: () => Promise<void>): Promise<number> {
  let hits = 0;
  const server = nodeHttp.createServer((_req, res) => {
    hits += 1;
    res.end();
  });
  await new Promise((resolve) => {
    server.once("listening", resolve);
    server.once("error", resolve);
    server.listen(80, "127.0.0.1");
  });
  try {
    await fn();
  } finally {
    server.close();
  }
  return hits;
}

async function unauthenticatedProxyReply(
  app: AppContext,
  port: number,
): Promise<string> {
  const socket = usesEgressRelay()
    ? tls.connect({
        host: "127.0.0.1",
        port,
        servername: RELAY_PROXY_HOST,
        ca: await egressCaPem(app),
      })
    : net.connect({ host: "127.0.0.1", port });
  let reply = "";
  socket.on("data", (chunk: Buffer) => (reply += chunk.toString()));
  socket.on("error", () => undefined);
  const closed = new Promise((resolve) => socket.on("close", resolve));
  socket.write(
    `GET /anything HTTP/1.1\r\nHost: ${CREDENTIAL_DOMAIN}\r\nConnection: close\r\n\r\n`,
  );
  await closed;
  return reply;
}

describe.skipIf(!process.env["JUNIOR_DOCKER_SANDBOX_TEST"])(
  "Docker sandbox provider",
  () => {
    let appContext: AppContext;
    beforeEach(async () => {
      const { createApp, defineJuniorPlugins } = await import("@/app");
      ({ context: appContext } = await createApp({
        plugins: defineJuniorPlugins([
          defineJuniorPlugin({
            manifest: {
              name: "docker-egress",
              displayName: "Docker Egress",
              description: "Docker sandbox egress fixture",
              domains: [CREDENTIAL_DOMAIN],
            },
            hooks: {
              grantForEgress: () => ({
                name: "installation-read",
                access: "read",
                reason: "docker.read",
              }),
              issueCredential: () => ({
                type: "lease",
                lease: {
                  expiresAt: new Date(Date.now() + 60_000).toISOString(),
                  headerTransforms: [
                    {
                      domain: CREDENTIAL_DOMAIN,
                      headers: { Authorization: "Bearer docker-egress-test" },
                    },
                  ],
                },
              }),
            },
          }),
        ]),
        waitUntil(task) {
          if (typeof task === "function") void task();
        },
      }));
      onTestFinished(() => appContext.close());
      await appContext.state.connect();
    });

    it(
      "runs commands, keeps files across resume and snapshot, and routes egress",
      async () => {
        mswServer.use(
          http.all(`https://${CREDENTIAL_DOMAIN}/*`, echo),
          http.all(`https://${TRACE_DOMAIN}/*`, echo),
        );
        const sessions: SandboxSession[] = [];
        try {
          const session = await createDockerSandboxProvider(
            appContext,
          ).createSession({
            runtime: SANDBOX_RUNTIME,
            timeoutMs: SANDBOX_TIMEOUT_MS,
          });
          sessions.push(session);
          await session.writeFiles([{ path: "notes/a.txt", content: "kept" }]);
          const streamed = Buffer.alloc(3 * 1024 * 1024, 7);
          await session.writeFileStream({
            bytes: streamed.byteLength,
            open: async () => new Response(streamed).body!,
            path: "notes/streamed/b.bin",
          });
          expect(
            (
              await session.readFileToBuffer({ path: "notes/streamed/b.bin" })
            )?.equals(streamed),
          ).toBe(true);
          const resumed = await createDockerSandboxProvider(
            appContext,
          ).getSession({
            name: session.sandboxId,
          });
          expect(
            String(await resumed.readFileToBuffer({ path: "notes/a.txt" })),
          ).toBe("kept");

          await session.update({
            networkPolicy: buildSandboxEgressNetworkPolicy(appContext, {
              credentialToken: createSandboxEgressCredentialToken(appContext, {
                credentials: { actor: { type: "user", userId: "U123" } },
                egressId: session.sessionId,
                ttlMs: 60_000,
              }),
              traceConfig: { domains: [TRACE_DOMAIN] },
              traceHeaders: TRACE_HEADERS,
            }),
          });
          const credentialed = await curlJson(
            session,
            `https://${CREDENTIAL_DOMAIN}/anything`,
          );
          expect(credentialed["authorization"]).toBe(
            "Bearer docker-egress-test",
          );
          const traced = await curlJson(session, `https://${TRACE_DOMAIN}/get`);
          expect(traced).toMatchObject(TRACE_HEADERS);
          expect(traced["authorization"]).toBeUndefined();

          const plain = await session.runCommand({
            cmd: "curl",
            args: [
              "-sS",
              "-o",
              "/dev/null",
              "-w",
              "%{http_code}",
              `http://${CREDENTIAL_DOMAIN}/anything`,
            ],
          });
          expect(plain.stdout).toBe("403");

          const retargeted = await session.runCommand({
            cmd: "curl",
            args: [
              "-sS",
              "-o",
              "/dev/null",
              "-w",
              "%{http_code}",
              "--request-target",
              `https://${OTHER_DOMAIN}/`,
              `https://${CREDENTIAL_DOMAIN}/anything`,
            ],
          });
          expect(retargeted.stdout).toBe("400");

          expect(
            await unauthenticatedProxyReply(
              appContext,
              await proxyPort(appContext, session),
            ),
          ).toBe("");

          const loopbackHits = await countLoopbackHits(async () => {
            const blocked = await session.runCommand({
              cmd: "sh",
              args: [
                "-c",
                `for host in ${PRIVATE_HOSTS.join(" ")}; do curl -s -o /dev/null -m 5 -w '%{http_code} ' -H "Host: $host" http://${OTHER_DOMAIN}/; done`,
              ],
            });
            expect(blocked.stdout).toBe("000 ".repeat(PRIVATE_HOSTS.length));
          });
          expect(loopbackHits).toBe(0);

          const other = await session.runCommand({
            cmd: "curl",
            args: [
              "-sS",
              "-o",
              "/dev/null",
              "-w",
              "%{http_code}",
              `https://${OTHER_DOMAIN}/`,
            ],
          });
          expect(other.stdout).toBe("200");

          const { snapshotId } = await session.snapshot();
          const booted = await createDockerSandboxProvider(
            appContext,
          ).createSession({
            snapshotId,
            timeoutMs: SANDBOX_TIMEOUT_MS,
          });
          sessions.push(booted);
          expect(
            String(await booted.readFileToBuffer({ path: "notes/a.txt" })),
          ).toBe("kept");
        } finally {
          await Promise.all(sessions.map((session) => stopSession(session)));
        }
      },
      LIVE_TEST_TIMEOUT_MS,
    );
  },
);
