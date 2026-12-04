/**
 * Serve one loopback ACP process and run the official client through the
 * local dashboard authorization route. This is test equipment.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { serve } from "@hono/node-server";
import type * as Junior from "@/app";
import type * as JuniorInstrumentation from "@/instrumentation";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { createAppContext } from "@/app/context";
import { resolveAppPaths } from "@/chat/discovery";
import { createSandboxProvider } from "@/chat/sandbox/provider";
import { loadConfig } from "@/config";
import { createConversationWebHarness } from "../tests/fixtures/conversation";
import { streamScript } from "../tests/fixtures/conversation-work";

const DEFAULT_PORT = 3099;
const DEFAULT_REPLY = "Local Junior ACP completed this Turn.";
const JUNIOR_PACKAGE_ROOT = path.resolve(import.meta.dirname, "..");

function hasCreateApp(mod: unknown): mod is Pick<typeof Junior, "createApp"> {
  return (
    typeof mod === "object" &&
    mod !== null &&
    "createApp" in mod &&
    typeof mod.createApp === "function"
  );
}

function hasInitSentry(
  mod: unknown,
): mod is Pick<typeof JuniorInstrumentation, "initSentry"> {
  return (
    typeof mod === "object" &&
    mod !== null &&
    "initSentry" in mod &&
    typeof mod.initSentry === "function"
  );
}

function localPort(): number {
  const raw = process.env["JUNIOR_ACP_LOCAL_PORT"]?.trim();
  if (!raw) return DEFAULT_PORT;
  const port = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
    throw new Error("JUNIOR_ACP_LOCAL_PORT must be an integer from 0 to 65535");
  }
  return port;
}

// createApp loads the dashboard of the app in the working directory, and
// that dashboard imports the built Junior. Run the app from the same built
// copy, so the dashboard reads the context that createApp installs.
const appRequire = createRequire(path.join(process.cwd(), "package.json"));
const dashboardRequire = createRequire(
  appRequire.resolve("@sentry/junior-dashboard"),
);
const builtJunior = pathToFileURL(
  dashboardRequire.resolve("@sentry/junior"),
).href;
const instrumentation: unknown = await import(
  pathToFileURL(dashboardRequire.resolve("@sentry/junior/instrumentation")).href
);
if (!hasInitSentry(instrumentation)) {
  throw new Error("The built @sentry/junior/instrumentation has no initSentry");
}
instrumentation.initSentry();
const built: unknown = await import(builtJunior);
if (!hasCreateApp(built)) {
  throw new Error(`${builtJunior} does not export createApp`);
}
const { createApp } = built;

// Both contexts use the same Postgres. createApp moves the harness to its own
// context, so the app and the harness use one state.
const harnessContext = createAppContext({
  config: loadConfig({ env: process.env }),
  env: process.env,
  paths: resolveAppPaths(),
  sandboxProvider: createSandboxProvider,
});
await migrateSchema(harnessContext.sql);
const harness = await createConversationWebHarness(
  harnessContext,
  streamScript(process.env["JUNIOR_ACP_LOCAL_REPLY"]?.trim() || DEFAULT_REPLY),
);
// Use the loopback request origin, not deployed callback origins from env files.
delete process.env["JUNIOR_BASE_URL"];
delete process.env["VERCEL_PROJECT_PRODUCTION_URL"];
delete process.env["VERCEL_URL"];
const { app, context } = await createApp({
  conversationWork: harness.conversationWork,
  dashboard: { authRequired: false },
});
let drainActive = false;

/** Drain queued Conversation work while the smoke client waits. */
async function drainQueuedWork(): Promise<void> {
  if (drainActive || !harness.queue.hasQueuedMessages()) return;
  drainActive = true;
  try {
    await harness.drain();
  } catch (error) {
    console.error("Local ACP queue drain failed", error);
    exitAfterShutdown(1);
  } finally {
    drainActive = false;
  }
}

const drainTimer = setInterval(() => void drainQueuedWork(), 10);
const server = serve({
  fetch: app.fetch,
  hostname: "127.0.0.1",
  port: localPort(),
});
if (!server.listening) {
  await once(server, "listening");
}

const address = server.address() as AddressInfo;
const url = `http://127.0.0.1:${address.port}/api/acp`;
console.log(`Local ACP URL: ${url}`);

let smoke: ReturnType<typeof spawn> | undefined;
let shutdownPromise: Promise<void> | undefined;

/** Stop the HTTP client and server, then close both app contexts. */
function shutdown(): Promise<void> {
  shutdownPromise ??= (async () => {
    clearInterval(drainTimer);
    if (smoke?.exitCode === null && smoke.signalCode === null) {
      smoke.kill("SIGTERM");
    }
    server.close();
    await once(server, "close");
    await Promise.all([context.close(), harnessContext.close()]);
  })();
  return shutdownPromise;
}

/** Finish cleanup and exit from a terminal runtime edge. */
function exitAfterShutdown(code: number): void {
  void shutdown().then(
    () => process.exit(code),
    (error) => {
      console.error("Local ACP shutdown failed", error);
      process.exit(1);
    },
  );
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    exitAfterShutdown(signal === "SIGINT" ? 130 : 143);
  });
}

console.log("Running the official SDK smoke client...");
let smokeExitCode = 1;
try {
  smoke = spawn(process.execPath, ["--import", "tsx", "scripts/acp-smoke.ts"], {
    cwd: JUNIOR_PACKAGE_ROOT,
    env: {
      ...process.env,
      JUNIOR_ACP_FOLLOW_UP:
        process.env["JUNIOR_ACP_FOLLOW_UP"]?.trim() || "Send a follow-up.",
      JUNIOR_ACP_AUTO_AUTHORIZE: "true",
      JUNIOR_ACP_URL: url,
    },
    stdio: "inherit",
  });
  const [code, signal] = (await once(smoke, "exit")) as [
    number | null,
    NodeJS.Signals | null,
  ];
  if (signal) {
    throw new Error(`Local ACP smoke client stopped with ${signal}`);
  }
  smokeExitCode = code ?? 1;
} finally {
  await shutdown();
}
if (smokeExitCode !== 0) process.exitCode = smokeExitCode;
