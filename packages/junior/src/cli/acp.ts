import fs from "node:fs";
import path from "node:path";
import type net from "node:net";
import { createAcpBridge } from "./acp-bridge/bridge";
import {
  acpUrlPaths,
  createFileAcpConnectionStore,
  defaultAcpConfigDir,
} from "./acp-bridge/connection-store";
import {
  acpDaemonVersion,
  connectToAcpDaemon,
  runAcpDaemon,
  spawnAcpDaemon,
} from "./acp-bridge/daemon";
import { createDesktopSignIn } from "./acp-bridge/sign-in";

const DAEMON_IDLE_MS = 12 * 60 * 60 * 1000;

export const ACP_USAGE =
  "usage: junior acp --url <https://host/api/acp>\n       JUNIOR_ACP_URL=<url> junior acp";

export function parseAcpUrl(
  argv: string[],
  env: NodeJS.ProcessEnv,
): string | undefined {
  let url = env["JUNIOR_ACP_URL"]?.trim() || undefined;
  const args = argv.flatMap((arg) => arg.trim().split(/\s+/)).filter(Boolean);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--url") {
      url = args[index + 1];
      index += 1;
    } else if (arg?.startsWith("--url=")) {
      url = arg.slice("--url=".length);
    } else {
      return undefined;
    }
  }
  if (!url || !URL.canParse(url)) return undefined;
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return undefined;
  }
  return parsed.href;
}

function createLog(configDir: string): (line: string) => void {
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const logPath = path.join(configDir, "acp-bridge.log");
  return (line) => {
    const entry = `${new Date().toISOString()} ${line}\n`;
    process.stderr.write(entry);
    try {
      fs.appendFileSync(logPath, entry, { mode: 0o600 });
    } catch {}
  };
}

async function pipeStdio(socket: net.Socket): Promise<void> {
  await new Promise<void>((resolve) => {
    socket.once("close", () => resolve());
    socket.once("error", () => socket.destroy());
    process.stdin.pipe(socket);
    socket.pipe(process.stdout);
  });
}

export async function runAcp(
  argv: string[],
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const url = parseAcpUrl(argv, env);
  if (!url) {
    process.stderr.write(`${ACP_USAGE}\n`);
    return 1;
  }
  const configDir = defaultAcpConfigDir(env);
  const log = createLog(configDir);
  const paths = acpUrlPaths(configDir, url);
  const version = await acpDaemonVersion();
  if (env["JUNIOR_ACP_DAEMON"] === "1") {
    await runAcpDaemon({
      bridge: createAcpBridge({
        log,
        signIn: createDesktopSignIn(log),
        store: createFileAcpConnectionStore(paths.connection),
        url,
      }),
      idleMs: DAEMON_IDLE_MS,
      log,
      socketPath: paths.socket,
      version,
    });
    return 0;
  }
  const socket = await connectToAcpDaemon({
    log,
    socketPath: paths.socket,
    startDaemon: () => spawnAcpDaemon(env),
    version,
  });
  await pipeStdio(socket);
  return 0;
}
