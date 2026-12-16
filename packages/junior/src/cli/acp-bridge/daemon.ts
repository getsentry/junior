import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import type { Readable } from "node:stream";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import * as acp from "@agentclientprotocol/sdk";
import * as z from "zod";
import { mapBounded } from "@/fan-out";
import type { AcpBridge } from "./bridge";

const DAEMON_START_WAIT_MS = 15_000;
const DAEMON_START_RETRY_MS = 100;
const SOCKET_LOCK_STALE_MS = 10_000;

const daemonRecordSchema = z.object({
  pid: z.number().int().positive(),
  version: z.string(),
});

function errorCode(error: unknown): string | undefined {
  return error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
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

export async function acpDaemonVersion(): Promise<string> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const names = (await fs.readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name)
    .sort();
  const files = await mapBounded(names, async (name) => ({
    name,
    content: await fs.readFile(path.join(dir, name)),
  }));
  const hash = createHash("sha256");
  for (const file of files) hash.update(file.name).update(file.content);
  return hash.digest("hex").slice(0, 16);
}

function recordPath(socketPath: string): string {
  return `${socketPath}.json`;
}

async function runningDaemon(
  socketPath: string,
): Promise<z.infer<typeof daemonRecordSchema> | undefined> {
  const [socket, record] = await Promise.all([
    fs.stat(socketPath).catch(() => undefined),
    fs.stat(recordPath(socketPath)).catch(() => undefined),
  ]);
  if (!socket || !record || record.mtimeMs < socket.mtimeMs) return undefined;
  const parsed = daemonRecordSchema.safeParse(
    JSON.parse(await fs.readFile(recordPath(socketPath), "utf8")),
  );
  return parsed.success ? parsed.data : undefined;
}

async function poll<T>(
  attempt: () => Promise<T | undefined>,
  failure: string,
): Promise<T> {
  const deadline = Date.now() + DAEMON_START_WAIT_MS;
  /* oxlint-disable no-await-in-loop -- Wait for the daemon socket to change state. */
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, DAEMON_START_RETRY_MS));
    const value = await attempt();
    if (value !== undefined) return value;
  }
  /* oxlint-enable no-await-in-loop */
  throw new Error(failure);
}

async function isLive(socketPath: string): Promise<boolean> {
  const socket = await connectSocket(socketPath);
  socket?.destroy();
  return Boolean(socket);
}

async function claimSocket(
  server: net.Server,
  socketPath: string,
): Promise<boolean> {
  try {
    await listen(server, socketPath);
    return true;
  } catch (error) {
    if (errorCode(error) !== "EADDRINUSE") throw error;
  }
  if (await isLive(socketPath)) return false;
  const lockPath = `${socketPath}.lock`;
  const lock = await fs.stat(lockPath).catch(() => undefined);
  if (lock && Date.now() - lock.mtimeMs > SOCKET_LOCK_STALE_MS) {
    await fs.rm(lockPath, { force: true, recursive: true });
  }
  try {
    await fs.mkdir(lockPath);
  } catch (error) {
    if (errorCode(error) === "EEXIST") return false;
    throw error;
  }
  try {
    if (await isLive(socketPath)) return false;
    await fs.rm(socketPath, { force: true });
    await listen(server, socketPath);
    return true;
  } finally {
    await fs.rm(lockPath, { force: true, recursive: true });
  }
}

export async function runAcpDaemon(options: {
  bridge: AcpBridge;
  idleMs: number;
  log: (line: string) => void;
  socketPath: string;
  version: string;
}): Promise<void> {
  await fs.mkdir(path.dirname(options.socketPath), {
    recursive: true,
    mode: 0o700,
  });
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
  if (!(await claimSocket(server, options.socketPath))) {
    options.log("Another ACP daemon serves this URL");
    return;
  }
  await fs.chmod(options.socketPath, 0o600);
  const record = `${recordPath(options.socketPath)}.${process.pid}`;
  await fs.writeFile(
    record,
    JSON.stringify({ pid: process.pid, version: options.version }),
    { mode: 0o600 },
  );
  await fs.rename(record, recordPath(options.socketPath));
  options.log(`ACP daemon ${process.pid} listening on ${options.socketPath}`);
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
  version: string;
}): Promise<net.Socket> {
  const existing = await connectSocket(options.socketPath);
  if (existing) {
    const running = await runningDaemon(options.socketPath);
    if (!running || running.version === options.version) return existing;
    existing.destroy();
    options.log(`Stopping ACP daemon ${running.pid}, which runs other code`);
    try {
      process.kill(running.pid, "SIGTERM");
    } catch (error) {
      if (errorCode(error) !== "ESRCH") throw error;
    }
    await poll(
      async () => ((await isLive(options.socketPath)) ? undefined : true),
      `The ACP daemon ${running.pid} did not stop`,
    );
  }
  options.log("Starting the ACP daemon");
  options.startDaemon();
  return await poll(
    async () => await connectSocket(options.socketPath),
    `The ACP daemon did not start at ${options.socketPath}`,
  );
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
