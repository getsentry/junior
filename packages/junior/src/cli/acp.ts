import fs from "node:fs";
import path from "node:path";
import type net from "node:net";
import { Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import {
  promptEndpoint,
  savedEndpoint,
  setupAgent,
  parseEndpoint,
  signInAndSave,
} from "./acp-bridge/setup";
import { ACP_LOGOUT_METHOD, createAcpBridge } from "./acp-bridge/bridge";
import {
  acpUrlPaths,
  createFileAcpConnectionStore,
  defaultAcpConfigDir,
} from "./acp-bridge/connection-store";
import {
  acpDaemonVersion,
  connectToAcpDaemon,
  nodeReadableStream,
  runAcpDaemon,
  spawnAcpDaemon,
} from "./acp-bridge/daemon";
import { desktopAvailable, desktopNotification } from "./acp-bridge/loopback";
import { createDesktopSignIn } from "./acp-bridge/sign-in";

const DAEMON_IDLE_MS = 12 * 60 * 60 * 1000;

export const ACP_USAGE =
  "usage: junior acp setup [--device-code]\n       junior acp logout [--url <https://host/api/acp>]\n       junior acp [--url <https://host/api/acp>]\n       JUNIOR_ACP_URL=<url> junior acp";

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
  return url ? parseEndpoint(url)?.href : undefined;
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
  const configDir = defaultAcpConfigDir(env);
  const daemon = env["JUNIOR_ACP_DAEMON"] === "1";
  const command = argv.join(" ").trim();
  const logout = argv[0] === "logout";
  const setup = /^(?:acp )?setup(?: --device-code)?$/.test(command);
  let url: string | undefined;
  const args = logout ? argv.slice(1) : argv;
  if (setup) {
    url = daemon ? parseAcpUrl([], env) : await promptEndpoint();
  } else if (args.length || env["JUNIOR_ACP_URL"]?.trim()) {
    url = parseAcpUrl(args, env);
  } else {
    url = await savedEndpoint(configDir);
    if (!url && !logout) {
      const stream = acp.ndJsonStream(
        Writable.toWeb(process.stdout),
        nodeReadableStream(process.stdin),
      );
      await setupAgent().connect(stream).closed;
      return 0;
    }
  }
  if (!url) {
    process.stderr.write(`${ACP_USAGE}\n`);
    return 1;
  }
  const paths = acpUrlPaths(configDir, url);
  const log = createLog(configDir);
  const version = await acpDaemonVersion();
  if (daemon) {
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
    startDaemon: () => spawnAcpDaemon({ ...env, JUNIOR_ACP_URL: url }),
    version,
  });
  if (desktopAvailable(env) && !command.endsWith("--device-code")) {
    socket.write(JSON.stringify(desktopNotification) + "\n");
  }
  if (setup || logout) {
    try {
      const stream = acp.ndJsonStream(
        Writable.toWeb(socket),
        nodeReadableStream(socket),
      );
      if (logout) {
        await acp
          .client({ name: "junior-logout" })
          .connectWith(stream, async (client) => {
            await client.request(ACP_LOGOUT_METHOD, {});
          });
        process.stderr.write("Signed out of ACP.\n");
        return 0;
      }
      await signInAndSave({
        stream,
        configDir,
        url,
        signIn: createDesktopSignIn((line) =>
          process.stderr.write(`${line}\n`),
        ),
      });
      process.stderr.write(`Signed in to ${url}\n`);
    } finally {
      socket.destroy();
    }
  } else {
    await pipeStdio(socket);
  }
  return 0;
}
