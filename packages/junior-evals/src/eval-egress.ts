import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { tmpdir } from "node:os";
import type { AppContext } from "@/app/context";
import path from "node:path";
import { Agent, fetch as directFetch } from "undici";
import type { SandboxEgressHttpInterceptor } from "@/chat/sandbox/egress/proxy";
import type { SandboxEgressProxyOptions } from "@/handlers/sandbox-egress-proxy";

const QUICK_TUNNEL_URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/i;
const QUICK_TUNNEL_START_TIMEOUT_MS = 30_000;
const QUICK_TUNNEL_CONNECTED_PATTERN = /Registered tunnel connection/i;
const PUBLIC_HEALTH_TIMEOUT_MS = 20_000;
const QUICK_TUNNEL_ATTEMPTS = 5;
const QUICK_TUNNEL_RETRY_BASE_DELAY_MS = 1_000;
const QUICK_TUNNEL_RETRY_MAX_DELAY_MS = 5_000;
const RESET_PATH = "/__junior_eval/reset";
const STATE_PATH = "/__junior_eval/state";

/** The start of one test, as the worker sends it. */
export interface EvalEgressReset {
  /** The eval clock of the worker. See `src/eval-clock.ts`. */
  nowMs: number;
}

interface EvalEgressOptions {
  /** The app whose plugin credentials the proxy adds to sandbox requests. */
  app: AppContext;
  interceptHttp?: SandboxEgressHttpInterceptor;
  readFixtureState?: () => Promise<unknown> | unknown;
  resetFixtures?: (reset: EvalEgressReset) => Promise<void> | void;
  verifyOidc?: SandboxEgressProxyOptions["verifyOidc"];
  verifyPublicUrl?: (baseUrl: string) => Promise<void>;
}

/** Running suite-level eval egress resources. */
export interface EvalEgress {
  baseUrl: string;
  close(): Promise<void>;
  controlToken: string;
  controlUrl: string;
  stateUrl: string;
}

/** Extract the public Quick Tunnel URL from cloudflared output. */
function extractQuickTunnelUrl(output: string): string | undefined {
  return output.match(QUICK_TUNNEL_URL_PATTERN)?.[0];
}

function requestHeadersFromNode(
  headers: Record<string, string | string[] | undefined>,
): Headers {
  const result = new Headers();
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) result.append(key, item);
    } else {
      result.set(key, value);
    }
  }
  return result;
}

function listen(server: Server, port = 0): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("Eval egress server did not bind to a TCP port"));
        return;
      }
      resolve(address.port);
    });
  });
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
    // The tunnel is stopped. Do not wait for partial requests it left behind.
    server.closeAllConnections();
  });
}

async function writeResponse(
  target: ServerResponse,
  response: Response,
): Promise<void> {
  target.statusCode = response.status;
  target.statusMessage = response.statusText;
  for (const [key, value] of response.headers) {
    target.setHeader(key, value);
  }

  if (!response.body) {
    target.end();
    return;
  }

  const reader = response.body.getReader();
  try {
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- Each chunk is read after the chunk before.
      const next = await reader.read();
      if (next.done) break;
      target.write(next.value);
    }
    target.end();
  } finally {
    reader.releaseLock();
  }
}

/** Read the JSON body of a reset request from the worker. */
async function readReset(incoming: IncomingMessage): Promise<EvalEgressReset> {
  const chunks: Buffer[] = [];
  for await (const chunk of incoming) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
    nowMs?: unknown;
  };
  if (typeof body.nowMs !== "number" || !Number.isFinite(body.nowMs)) {
    throw new Error("Eval egress reset did not include the worker time");
  }
  return { nowMs: body.nowMs };
}

/** Serve health checks and credentialed sandbox requests for the eval worker. */
function createEvalEgressServer(options: EvalEgressOptions): {
  controlToken: string;
  server: Server;
} {
  const controlToken = randomUUID();
  let proxyRequest:
    | Promise<typeof import("@/handlers/sandbox-egress-proxy").ALL>
    | undefined;
  const loadProxyRequest = () =>
    (proxyRequest ??= import("@/handlers/sandbox-egress-proxy").then(
      (module) => module.ALL,
    ));

  const server = createServer((incoming, outgoing) => {
    void (async () => {
      try {
        if (incoming.url === "/health") {
          outgoing.setHeader("content-type", "application/json");
          outgoing.end(JSON.stringify({ ok: true }));
          return;
        }

        if (incoming.url === RESET_PATH && incoming.method === "POST") {
          if (incoming.headers.authorization !== `Bearer ${controlToken}`) {
            outgoing.statusCode = 401;
            outgoing.end("Unauthorized\n");
            return;
          }
          await options.resetFixtures?.(await readReset(incoming));
          outgoing.statusCode = 204;
          outgoing.end();
          return;
        }

        if (incoming.url === STATE_PATH && incoming.method === "GET") {
          if (incoming.headers.authorization !== `Bearer ${controlToken}`) {
            outgoing.statusCode = 401;
            outgoing.end("Unauthorized\n");
            return;
          }
          outgoing.setHeader("content-type", "application/json");
          outgoing.end(
            JSON.stringify((await options.readFixtureState?.()) ?? {}),
          );
          return;
        }

        const request = new Request(
          new URL(incoming.url ?? "/", `http://${incoming.headers.host}`).href,
          {
            method: incoming.method ?? "GET",
            headers: requestHeadersFromNode(incoming.headers),
            ...(incoming.method === "GET" || incoming.method === "HEAD"
              ? undefined
              : {
                  // Node fetch streams a Readable body with `duplex: "half"`;
                  // the DOM BodyInit type does not include it.
                  // oxlint-disable-next-line anti-slop/no-chained-type-assertions
                  body: incoming as unknown as BodyInit,
                  duplex: "half",
                }),
          },
        );
        // Delay the product handler import until Postgres setup replaces DATABASE_URL.
        const handleProxyRequest = await loadProxyRequest();
        await writeResponse(
          outgoing,
          await handleProxyRequest(options.app, request, {
            ...(options.interceptHttp
              ? { interceptHttp: options.interceptHttp }
              : undefined),
            ...(options.verifyOidc
              ? { verifyOidc: options.verifyOidc }
              : undefined),
          }),
        );
      } catch (error) {
        console.error(
          "Eval egress server request failed",
          error instanceof Error ? error.message : String(error),
        );
        outgoing.statusCode = 500;
        outgoing.setHeader("content-type", "text/plain; charset=utf-8");
        outgoing.end("Eval egress server error\n");
      }
    })();
  });

  return {
    server,
    controlToken,
  };
}

/** Wait until cloudflared has both allocated and connected the Quick Tunnel. */
function waitForQuickTunnel(tunnel: ChildProcess): Promise<{
  baseUrl: string;
  output: () => string;
}> {
  return new Promise((resolve, reject) => {
    let output = "";
    let settled = false;
    let baseUrl: string | undefined;
    let connected = false;
    const timer = setTimeout(() => {
      fail(
        new Error(
          `cloudflared did not provide a Quick Tunnel URL within ${QUICK_TUNNEL_START_TIMEOUT_MS}ms${output ? `:\n${output}` : ""}`,
        ),
      );
    }, QUICK_TUNNEL_START_TIMEOUT_MS);

    const cleanupControlListeners = () => {
      clearTimeout(timer);
      tunnel.off("error", fail);
      tunnel.off("exit", handleExit);
    };
    const succeed = () => {
      if (!baseUrl || !connected) return;
      if (settled) return;
      settled = true;
      cleanupControlListeners();
      resolve({ baseUrl, output: () => output });
    };
    function fail(error: Error) {
      if (settled) return;
      settled = true;
      cleanupControlListeners();
      tunnel.stdout?.off("data", handleOutput);
      tunnel.stderr?.off("data", handleOutput);
      reject(error);
    }
    function handleExit(code: number | null, signal: NodeJS.Signals | null) {
      fail(
        new Error(
          `cloudflared exited before providing a Quick Tunnel URL (code=${code ?? "none"}, signal=${signal ?? "none"})${output ? `:\n${output}` : ""}`,
        ),
      );
    }
    function handleOutput(chunk: Buffer | string) {
      output = `${output}${chunk.toString()}`.slice(-20_000);
      baseUrl ??= extractQuickTunnelUrl(output);
      connected ||= QUICK_TUNNEL_CONNECTED_PATTERN.test(output);
      succeed();
    }

    tunnel.once("error", fail);
    tunnel.once("exit", handleExit);
    tunnel.stdout?.on("data", handleOutput);
    tunnel.stderr?.on("data", handleOutput);
  });
}

/** Stop cloudflared before the worker releases its local proxy server. */
async function stopTunnel(tunnel: ChildProcess): Promise<void> {
  if (tunnel.exitCode !== null || tunnel.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    let failureTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (forceTimer) clearTimeout(forceTimer);
      if (failureTimer) clearTimeout(failureTimer);
      tunnel.off("close", finish);
      resolve();
    };
    forceTimer = setTimeout(() => {
      if (!tunnel.kill("SIGKILL")) {
        reject(new Error("cloudflared did not accept SIGKILL"));
        return;
      }
      failureTimer = setTimeout(() => {
        reject(new Error("cloudflared did not close after SIGKILL"));
      }, 5_000);
    }, 5_000);
    tunnel.once("close", finish);
    tunnel.kill("SIGTERM");
  });
}

/** Wait until the public tunnel route reaches the real proxy handler. */
async function waitForPublicProxy(baseUrl: string): Promise<void> {
  // A connected tunnel can precede its DNS record. An early lookup can cache
  // NXDOMAIN for 30 minutes. Wait before the first lookup, not after it fails.
  // Verified on six runners: https://github.com/getsentry/junior/actions/runs/35939718977
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  const deadline = Date.now() + PUBLIC_HEALTH_TIMEOUT_MS;
  let lastError: unknown;
  // Roach proxies every host that `roach.json` does not list in `noProxy`,
  // such as the leased tunnel host. Check the route without the proxy.
  const direct = new Agent();
  try {
    /* oxlint-disable no-await-in-loop -- Poll until the proxy answers or the deadline passes. */
    while (Date.now() < deadline) {
      try {
        const response = await directFetch(
          new URL("/api/internal/sandbox-egress", baseUrl),
          {
            dispatcher: direct,
            signal: AbortSignal.timeout(3_000),
            redirect: "manual",
          },
        );
        await response.body?.cancel();
        if (response.status === 401) return;
        lastError = new Error(`HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    /* oxlint-enable no-await-in-loop */
  } finally {
    await direct.close();
  }
  throw new Error(
    `Eval egress proxy was not publicly reachable at ${baseUrl}: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
    { cause: lastError },
  );
}

/** Start one public egress proxy for the complete eval worker lifecycle. */
export async function startEvalEgress(
  options: EvalEgressOptions,
): Promise<EvalEgress> {
  const { controlToken, server } = createEvalEgressServer(options);
  let configDir: string | undefined;
  let tunnel: ChildProcess | undefined;
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    try {
      if (tunnel) await stopTunnel(tunnel);
    } finally {
      try {
        if (server.listening) await closeServer(server);
      } finally {
        if (configDir) await rm(configDir, { force: true, recursive: true });
      }
    }
  };

  try {
    // In CI, `scripts/eval-tunnel.mjs` leases a tunnel to this port. Use its
    // route, and use a Quick Tunnel when the route does not work.
    const tunnelUrl = process.env["JUNIOR_EVAL_EGRESS_URL"];
    const port = await listen(
      server,
      tunnelUrl ? Number(process.env["JUNIOR_EVAL_EGRESS_PORT"]) : 0,
    );
    if (tunnelUrl) {
      try {
        await (options.verifyPublicUrl ?? waitForPublicProxy)(tunnelUrl);
        return {
          baseUrl: tunnelUrl,
          close,
          controlToken,
          controlUrl: new URL(RESET_PATH, `http://127.0.0.1:${port}`).href,
          stateUrl: new URL(STATE_PATH, `http://127.0.0.1:${port}`).href,
        };
      } catch (error) {
        console.warn(
          `[evals] Leased tunnel ${tunnelUrl} failed; using a Quick Tunnel`,
          error,
        );
      }
    }
    configDir = await mkdtemp(path.join(tmpdir(), "junior-eval-egress-"));
    const configPath = path.join(configDir, "config.yml");
    await writeFile(configPath, "{}\n", "utf8");
    const errors: Error[] = [];
    /* oxlint-disable no-await-in-loop -- Try the next tunnel only after the attempt before fails. */
    for (let attempt = 1; attempt <= QUICK_TUNNEL_ATTEMPTS; attempt += 1) {
      const startedAt = Date.now();
      tunnel = spawn(
        "cloudflared",
        [
          "tunnel",
          "--config",
          configPath,
          "--no-autoupdate",
          "--loglevel",
          "info",
          "--protocol",
          "http2",
          "--transport-loglevel",
          "error",
          "--url",
          `http://127.0.0.1:${port}`,
        ],
        { stdio: ["ignore", "pipe", "pipe"] },
      );
      let connectedTunnel:
        | Awaited<ReturnType<typeof waitForQuickTunnel>>
        | undefined;
      try {
        connectedTunnel = await waitForQuickTunnel(tunnel);
        const { baseUrl } = connectedTunnel;
        await (options.verifyPublicUrl ?? waitForPublicProxy)(baseUrl);
        return {
          baseUrl,
          close,
          controlToken,
          controlUrl: new URL(RESET_PATH, `http://127.0.0.1:${port}`).href,
          stateUrl: new URL(STATE_PATH, `http://127.0.0.1:${port}`).href,
        };
      } catch (error) {
        const failure = new Error(
          `Quick Tunnel attempt ${attempt} failed after ${Date.now() - startedAt}ms${connectedTunnel ? ` at ${connectedTunnel.baseUrl}:\n${connectedTunnel.output()}` : ""}`,
          { cause: error },
        );
        errors.push(failure);
        await stopTunnel(tunnel);
        tunnel = undefined;
        if (attempt < QUICK_TUNNEL_ATTEMPTS) {
          const retryDelayMs = Math.min(
            QUICK_TUNNEL_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1),
            QUICK_TUNNEL_RETRY_MAX_DELAY_MS,
          );
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        }
      }
    }
    /* oxlint-enable no-await-in-loop */
    throw new AggregateError(
      errors,
      `Eval egress failed after ${QUICK_TUNNEL_ATTEMPTS} Quick Tunnel attempts`,
    );
  } catch (error) {
    try {
      await close();
    } catch (cleanupError) {
      // oxlint-disable-next-line eslint/preserve-caught-error -- `errors` keeps both failures; `cause` keeps the startup failure first.
      throw new AggregateError(
        [error, cleanupError],
        "Eval egress startup and cleanup failed",
        { cause: error },
      );
    }
    throw error;
  }
}
