import { describe, expect, it } from "vitest";
import * as z from "zod";
import type { TracePropagationHeaders } from "@/chat/logging";
import { buildSandboxEgressNetworkPolicy } from "@/chat/egress/policy";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { stopSession, type SandboxSession } from "@/chat/sandbox/workspace";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const TRACE_PORT = 3000;
const OTHER_PORT = 3001;
const ECHO_SERVER_PATH = "/tmp/echo-headers.mjs";
const ECHO_READY_PATH = "/tmp/echo-headers.ready";
const ECHO_SERVER = `
import { createServer } from "node:http";
import { writeFileSync } from "node:fs";
let listening = 0;
for (const port of [${TRACE_PORT}, ${OTHER_PORT}]) {
  createServer((request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ headers: request.headers }));
  }).listen(port, "0.0.0.0", () => {
    listening += 1;
    if (listening === 2) writeFileSync("${ECHO_READY_PATH}", "");
  });
}
`;
const TRACE_HEADERS = {
  "sentry-trace": "0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-1",
  baggage:
    "sentry-trace_id=0af7651916cd43dd8448eb211c80319c,sentry-environment=sandbox-egress-test",
  traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01",
} satisfies TracePropagationHeaders;
const SANDBOX_TIMEOUT_MS = 5 * 60 * 1000;
const LIVE_TEST_TIMEOUT_MS = 3 * 60 * 1000;

function sandboxCredentialsReady(): boolean {
  if (process.env["VERCEL_OIDC_TOKEN"]?.trim()) return true;
  return Boolean(
    process.env["VERCEL_TOKEN"]?.trim() &&
    process.env["VERCEL_TEAM_ID"]?.trim() &&
    process.env["VERCEL_PROJECT_ID"]?.trim(),
  );
}

const echoResponseSchema = z.object({
  headers: z.record(z.string(), z.string()),
});

async function startEchoServer(session: SandboxSession): Promise<void> {
  await session.writeFiles([{ path: ECHO_SERVER_PATH, content: ECHO_SERVER }]);
  const result = await session.runCommand({
    cmd: "sh",
    args: [
      "-c",
      `node ${ECHO_SERVER_PATH} >/tmp/echo-headers.log 2>&1 &
while [ ! -e ${ECHO_READY_PATH} ]; do kill -0 $! || exit 1; sleep 0.05; done`,
    ],
  });
  expect(result.exitCode).toBe(0);
}

async function echoedHeaders(
  session: SandboxSession,
  url: string,
): Promise<Record<string, string>> {
  const result = await session.runCommand({
    cmd: "curl",
    args: ["-sS", "--fail-with-body", "--max-time", "30", url],
  });
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  return echoResponseSchema.parse(JSON.parse(result.stdout)).headers;
}

describe.skipIf(!sandboxCredentialsReady())(
  "Sandbox egress trace headers",
  () => {
    it(
      "adds trace headers to trace-only domains after a network policy update",
      async () => {
        const session = await testApp().sandboxProvider.createSession({
          runtime: SANDBOX_RUNTIME,
          timeoutMs: SANDBOX_TIMEOUT_MS,
          persistent: false,
          networkPolicy: buildSandboxEgressNetworkPolicy(testApp()),
        });
        try {
          await startEchoServer(session);
          const traceUrl = await session.createPreview?.(TRACE_PORT);
          const otherUrl = await session.createPreview?.(OTHER_PORT);
          if (!traceUrl || !otherUrl) {
            throw new Error("The Vercel Sandbox did not return Preview URLs");
          }
          const traceConfig = { domains: [new URL(traceUrl).host] };
          await session.update({
            networkPolicy: buildSandboxEgressNetworkPolicy(testApp(), {
              traceConfig,
              traceHeaders: TRACE_HEADERS,
            }),
          });

          expect(await echoedHeaders(session, traceUrl)).toMatchObject(
            TRACE_HEADERS,
          );
          const otherHeaders = await echoedHeaders(session, otherUrl);
          expect(
            Object.keys(otherHeaders).filter((name) => name in TRACE_HEADERS),
          ).toEqual([]);
        } finally {
          await stopSession(session);
        }
      },
      LIVE_TEST_TIMEOUT_MS,
    );
  },
);
