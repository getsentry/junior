import { pathToFileURL } from "node:url";
import { loadCliEnvFiles } from "./env";
import { formatCliFailure } from "./failure";
import { runCli } from "./run";
import type { JuniorPluginSet } from "../plugins";

// bin/junior.mjs loads this module and formats its own failures with this.
export { formatCliFailure } from "./failure";

const SENTRY_FLUSH_TIMEOUT_MS = 2_000;

async function flushSentry(): Promise<void> {
  const mod = await import("../chat/sentry");
  await mod.flush(SENTRY_FLUSH_TIMEOUT_MS);
}

async function initSentry(): Promise<void> {
  const mod = await import("../instrumentation");
  mod.initSentry();
}

async function runInit(dir: string): Promise<void> {
  const mod = await import("./init");
  await mod.runInit(dir);
}

async function runSnapshotCreate(
  pluginSet: JuniorPluginSet | null | undefined,
): Promise<void> {
  const mod = await import("./snapshot-create");
  await mod.runSnapshotCreate(undefined, {
    pluginSet: pluginSet ?? undefined,
  });
}

async function runCheck(dir?: string): Promise<void> {
  const mod = await import("./check");
  await mod.runCheck(dir);
}

async function runUpgrade(pluginSet?: JuniorPluginSet | null): Promise<void> {
  const mod = await import("./upgrade");
  await mod.runUpgrade(undefined, { env: process.env, pluginSet });
}

async function runChat(
  argv: string[],
  pluginSet?: JuniorPluginSet | null,
): Promise<number> {
  const mod = await import("./chat");
  return await mod.runChat(argv, undefined, { pluginSet });
}

async function runAdmin(argv: string[]): Promise<number> {
  const mod = await import("./admin");
  return await mod.runAdmin(argv, process.env);
}

async function runServiceAccount(
  argv: string[],
  pluginSet: JuniorPluginSet | null | undefined,
): Promise<number> {
  const mod = await import("./service-account");
  return await mod.runServiceAccount(argv, {
    pluginSet: pluginSet ?? undefined,
  });
}

function topLevelCommand(argv: string[]): string | undefined {
  const normalized = argv[0] === "--" ? argv.slice(1) : argv;
  return normalized[0];
}

/** Run the packaged CLI entrypoint with plugin command bootstrap enabled. */
export async function runMain(
  argv: string[],
  options: { instrument?: boolean } = {},
): Promise<void> {
  // Stdout carries command output. Send info and debug logs to stderr.
  console.info = console.error;
  console.debug = console.error;
  loadCliEnvFiles();
  const instrument = options.instrument ?? true;
  if (instrument) {
    await initSentry();
  }
  const command = topLevelCommand(argv);
  // `admin` only needs core SQL, so it skips app plugin loading like `init`
  // does.
  const cliPluginsModule =
    command && command !== "init" && command !== "admin"
      ? await import("./plugins")
      : undefined;
  const pluginSet = cliPluginsModule
    ? ((await cliPluginsModule.loadCliPluginSet()) ?? null)
    : undefined;
  const pluginCommands =
    cliPluginsModule && pluginSet !== undefined
      ? await cliPluginsModule.loadCliPluginCommands(pluginSet)
      : undefined;
  const exitCode = await runCli(argv, {
    runAdmin,
    runServiceAccount: async (serviceAccountArgv) =>
      await runServiceAccount(serviceAccountArgv, pluginSet),
    runChat: async (chatArgv) => await runChat(chatArgv, pluginSet),
    runInit,
    runSnapshotCreate: async () => await runSnapshotCreate(pluginSet),
    runCheck,
    runUpgrade: async () => await runUpgrade(pluginSet),
    ...(pluginCommands ? { runPluginCommand: pluginCommands.run } : undefined),
  });
  if (instrument) {
    await flushSentry();
  }
  process.exit(exitCode);
}

function isDirectCliEntry(): boolean {
  return Boolean(
    process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href,
  );
}

if (isDirectCliEntry()) {
  runMain(process.argv.slice(2)).catch((error) => {
    void (async () => {
      console.error(`junior command failed: ${formatCliFailure(error)}`);
      await flushSentry();
      process.exit(1);
    })();
  });
}
