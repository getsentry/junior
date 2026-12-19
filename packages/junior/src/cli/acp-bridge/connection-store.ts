import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as z from "zod";
import { ACP_CONNECTION_IDLE_MS } from "../../api/acp/connection";

const storedConnectionSchema = z.object({
  connectionId: z.string().min(1),
  cookie: z.string().min(1),
  expiresAtMs: z.number().int(),
  initialTtlMs: z.number().int().nonnegative().optional(),
  initializeResult: z.record(z.string(), z.unknown()),
});

export type StoredAcpConnection = z.output<typeof storedConnectionSchema>;

export type AcpConnectionStore = {
  load(): Promise<StoredAcpConnection | undefined>;
  save(connection: StoredAcpConnection): Promise<void>;
  renew(connectionId: string, expiresAtMs: number): Promise<void>;
  remove(connectionId: string): Promise<void>;
};

export function defaultAcpConfigDir(env: NodeJS.ProcessEnv): string {
  const base =
    env["XDG_CONFIG_HOME"]?.trim() || path.join(os.homedir(), ".config");
  return path.join(base, "junior");
}

export function acpUrlPaths(
  configDir: string,
  url: string,
): { connection: string; socket: string } {
  const digest = createHash("sha256").update(url).digest("hex").slice(0, 16);
  return {
    connection: path.join(configDir, `acp-${digest}.json`),
    socket: path.join(configDir, `acp-${digest}.sock`),
  };
}

export function connectionExpiry(ttlMs: number): number {
  return Date.now() + Math.min(ttlMs, ACP_CONNECTION_IDLE_MS);
}

export function createFileAcpConnectionStore(
  filePath: string,
): AcpConnectionStore {
  async function load(): Promise<StoredAcpConnection | undefined> {
    const text = await fs.readFile(filePath, "utf8").catch(() => "");
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return undefined;
    }
    const parsed = storedConnectionSchema.safeParse(value);
    return parsed.success && parsed.data.expiresAtMs > Date.now()
      ? parsed.data
      : undefined;
  }

  async function save(connection: StoredAcpConnection): Promise<void> {
    await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
    const temporaryPath = `${filePath}.${process.pid}.tmp`;
    await fs.writeFile(temporaryPath, JSON.stringify(connection), {
      mode: 0o600,
    });
    await fs.rename(temporaryPath, filePath);
  }

  let queue = Promise.resolve();
  function serial<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(run);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  return {
    load: async () => await serial(load),
    save: async (connection) =>
      await serial(async () => await save(connection)),
    renew: async (connectionId, expiresAtMs) =>
      await serial(async () => {
        const stored = await load();
        if (stored?.connectionId !== connectionId) return;
        await save({ ...stored, expiresAtMs });
      }),
    remove: async (connectionId) =>
      await serial(async () => {
        const stored = await load();
        if (stored?.connectionId === connectionId) {
          await fs.rm(filePath, { force: true });
        }
      }),
  };
}
