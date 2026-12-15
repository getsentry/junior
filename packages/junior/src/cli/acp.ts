import fs from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import { runAcpBridge } from "./acp-bridge/bridge";
import {
  createFileAcpConnectionStore,
  defaultAcpConfigDir,
} from "./acp-bridge/connection-store";
import { createDesktopSignIn } from "./acp-bridge/sign-in";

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

function stdinStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start: (controller) => {
      process.stdin.on("data", (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk));
      });
      process.stdin.on("end", () => controller.close());
      process.stdin.on("error", (error) => controller.error(error));
    },
  });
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
  await runAcpBridge({
    client: acp.ndJsonStream(Writable.toWeb(process.stdout), stdinStream()),
    log,
    signIn: createDesktopSignIn(log),
    store: createFileAcpConnectionStore(configDir),
    url,
  });
  return 0;
}
