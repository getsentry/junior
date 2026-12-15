import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { Readable } from "node:stream";
import { Writable } from "node:stream";
import * as acp from "@agentclientprotocol/sdk";
import type { AcpBridge } from "./bridge";

const DAEMON_START_WAIT_MS = 15_000;
const DAEMON_START_RETRY_MS = 100;

export function acpDaemonSocketPath(configDir: string, url: string): string {
  const digest = createHash("sha256").update(url).digest("hex").slice(0, 16);
  return path.join(configDir, `acp-${digest}.sock`);
}

export function nodeReadableStream(
  source: Readable,
): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start: (controller) => {
      source.on("data", (chunk: Buffer) => {
        controller.enqueue(new Uint8Array(chunk));
      });
      source.on("end", () => controller.close());
      source.on("error", (error) => controller.error(error));
    },
  });
}

function connectSocket(socketPath: string): Promise<net.Socket | undefined> {
  return new Promise((resolve) => {
    const socket = net.createConnection(socketPath);
    socket.once("connect", () => resolve(socket));
    socket.once("error", () => {
      socket.destroy();
      resolve(undefined);
    });
  });
}

async function listen(server: net.Server, socketPath: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

export async function runAcpDaemon(options: {
  bridge: AcpBridge;
  idleMs: number;
  log: (line: string) => void;
  socketPath: string;
}): Promise<void> {
  await fs.mkdir(path.dirname(options.socketPath), {
    recursive: true,
    mode: 0o700,
  });
  const live = await connectSocket(options.socketPath);
  if (live) {
    live.destroy();
    options.log("Another ACP daemon serves this URL");
    return;
  }
  await fs.rm(options.socketPath, { force: true });
  let idleTimer: NodeJS.Timeout | undefined;
  let stop!: () => void;
  const stopped = new Promise<void>((resolve) => {
    stop = resolve;
  });
  const scheduleIdleExit = () => {
    clearTimeout(idleTimer);
    if (options.bridge.clientCount() > 0) return;
    idleTimer = setTimeout(stop, options.idleMs);
  };
  const server = net.createServer((socket) => {
    clearTimeout(idleTimer);
    void options.bridge
      .attach(
        acp.ndJsonStream(Writable.toWeb(socket), nodeReadableStream(socket)),
      )
      .finally(() => {
        socket.destroy();
        scheduleIdleExit();
      });
  });
  await listen(server, options.socketPath);
  await fs.chmod(options.socketPath, 0o600);
  options.log(`ACP daemon listening on ${options.socketPath}`);
  scheduleIdleExit();
  await stopped;
  options.log("ACP daemon is idle; stopping");
  options.bridge.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

export async function connectToAcpDaemon(options: {
  log: (line: string) => void;
  socketPath: string;
  startDaemon: () => void;
}): Promise<net.Socket> {
  const existing = await connectSocket(options.socketPath);
  if (existing) return existing;
  options.log("Starting the ACP daemon");
  options.startDaemon();
  const deadline = Date.now() + DAEMON_START_WAIT_MS;
  /* oxlint-disable no-await-in-loop -- Wait for the daemon socket to accept connections. */
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, DAEMON_START_RETRY_MS));
    const socket = await connectSocket(options.socketPath);
    if (socket) return socket;
  }
  /* oxlint-enable no-await-in-loop */
  throw new Error(`The ACP daemon did not start at ${options.socketPath}`);
}

export function spawnAcpDaemon(env: NodeJS.ProcessEnv): void {
  const child = spawn(
    process.execPath,
    [...process.execArgv, ...process.argv.slice(1)],
    {
      detached: true,
      env: { ...env, JUNIOR_ACP_DAEMON: "1" },
      stdio: "ignore",
    },
  );
  child.on("error", () => undefined);
  child.unref();
}
