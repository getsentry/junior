import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as z from "zod";

const CONNECTION_TTL_MS = 24 * 60 * 60 * 1000;
const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 5_000;
const LOCK_RETRY_MS = 25;

const storedConnectionSchema = z.object({
  connectionId: z.string().min(1),
  cookie: z.string().min(1),
  expiresAtMs: z.number().int(),
  initializeResult: z.record(z.string(), z.unknown()),
  ownerPid: z.number().int().optional(),
});

const storeFileSchema = z.object({
  version: z.literal(1),
  connections: z.record(z.string(), z.array(storedConnectionSchema)),
});

export type StoredAcpConnection = z.output<typeof storedConnectionSchema>;

export interface AcpConnectionStore {
  claim(url: string): Promise<StoredAcpConnection | undefined>;
  save(url: string, connection: StoredAcpConnection): Promise<void>;
  renew(url: string, connectionId: string): Promise<void>;
  release(url: string, connectionId: string): Promise<void>;
  remove(url: string, connectionId: string): Promise<void>;
}

type StoreFile = z.output<typeof storeFileSchema>;

export function defaultAcpConfigDir(env: NodeJS.ProcessEnv): string {
  const base =
    env["XDG_CONFIG_HOME"]?.trim() || path.join(os.homedir(), ".config");
  return path.join(base, "junior");
}

export function connectionExpiry(nowMs = Date.now()): number {
  return nowMs + CONNECTION_TTL_MS;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}

function processIsAlive(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) === "EPERM";
  }
}

export function createMemoryAcpConnectionStore(): AcpConnectionStore {
  let file: StoreFile = { version: 1, connections: {} };
  return createStore({
    read: async () => file,
    write: async (next) => {
      file = structuredClone(next);
    },
    withLock: async (run) => await run(),
  });
}

export function createFileAcpConnectionStore(dir: string): AcpConnectionStore {
  const filePath = path.join(dir, "acp-connections.json");
  const lockPath = `${filePath}.lock`;

  async function acquireLock(): Promise<void> {
    const deadline = Date.now() + LOCK_WAIT_MS;
    /* oxlint-disable no-await-in-loop -- Retry the lock until it is free. */
    while (true) {
      try {
        const handle = await fs.open(lockPath, "wx", 0o600);
        await handle.close();
        return;
      } catch (error) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
      const stat = await fs.stat(lockPath).catch(() => undefined);
      if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
        await fs.rm(lockPath, { force: true });
        continue;
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for ${lockPath}`);
      }
      await new Promise((resolve) => setTimeout(resolve, LOCK_RETRY_MS));
    }
    /* oxlint-enable no-await-in-loop */
  }

  return createStore({
    read: async () => {
      const text = await fs.readFile(filePath, "utf8").catch((error) => {
        if (errorCode(error) === "ENOENT") return "";
        throw error;
      });
      if (!text) return { version: 1, connections: {} };
      const parsed = storeFileSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : { version: 1, connections: {} };
    },
    write: async (next) => {
      const temporaryPath = `${filePath}.${process.pid}.tmp`;
      await fs.writeFile(temporaryPath, JSON.stringify(next, null, 2), {
        mode: 0o600,
      });
      await fs.chmod(temporaryPath, 0o600);
      await fs.rename(temporaryPath, filePath);
    },
    withLock: async (run) => {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 });
      await acquireLock();
      try {
        return await run();
      } finally {
        await fs.rm(lockPath, { force: true });
      }
    },
  });
}

function createStore(io: {
  read: () => Promise<StoreFile>;
  write: (file: StoreFile) => Promise<void>;
  withLock: <T>(run: () => Promise<T>) => Promise<T>;
}): AcpConnectionStore {
  async function update<T>(
    url: string,
    change: (entries: StoredAcpConnection[]) => {
      entries: StoredAcpConnection[];
      value: T;
    },
  ): Promise<T> {
    return await io.withLock(async () => {
      const file = await io.read();
      const now = Date.now();
      const live = (file.connections[url] ?? []).filter(
        (entry) => entry.expiresAtMs > now,
      );
      const { entries, value } = change(live);
      if (entries.length > 0) {
        file.connections[url] = entries;
      } else {
        delete file.connections[url];
      }
      await io.write(file);
      return value;
    });
  }

  return {
    claim: async (url) =>
      await update(url, (entries) => {
        const index = entries.findIndex(
          (entry) =>
            entry.ownerPid === undefined || !processIsAlive(entry.ownerPid),
        );
        const entry = entries[index];
        if (!entry) return { entries, value: undefined };
        const claimed = { ...entry, ownerPid: process.pid };
        return {
          entries: entries.map((candidate, position) =>
            position === index ? claimed : candidate,
          ),
          value: claimed,
        };
      }),
    save: async (url, connection) =>
      await update(url, (entries) => ({
        entries: [
          ...entries.filter(
            (entry) => entry.connectionId !== connection.connectionId,
          ),
          { ...connection, ownerPid: process.pid },
        ],
        value: undefined,
      })),
    renew: async (url, connectionId) =>
      await update(url, (entries) => ({
        entries: entries.map((entry) =>
          entry.connectionId === connectionId
            ? { ...entry, expiresAtMs: connectionExpiry() }
            : entry,
        ),
        value: undefined,
      })),
    release: async (url, connectionId) =>
      await update(url, (entries) => ({
        entries: entries.map((entry) => {
          if (entry.connectionId !== connectionId) return entry;
          const { ownerPid: _ownerPid, ...released } = entry;
          return released;
        }),
        value: undefined,
      })),
    remove: async (url, connectionId) =>
      await update(url, (entries) => ({
        entries: entries.filter((entry) => entry.connectionId !== connectionId),
        value: undefined,
      })),
  };
}
