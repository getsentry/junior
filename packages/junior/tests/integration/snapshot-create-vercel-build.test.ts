import fs from "node:fs";
import { afterAll, describe, expect, it, vi } from "vitest";

const { appRoot, originalEnv } = await vi.hoisted(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const originalEnv = { ...process.env };
  delete process.env["NODE_ENV"];
  delete process.env["JUNIOR_STATE_ADAPTER"];
  process.env["VERCEL"] = "1";
  process.env["VERCEL_ENV"] = "production";
  process.env["REDIS_URL"] =
    process.env["REDIS_URL"]?.trim() || "redis://localhost:6382";
  process.env["JUNIOR_STATE_KEY_PREFIX"] = `junior_test_${crypto.randomUUID()}`;

  const appRoot = fs.mkdtempSync(path.join(os.tmpdir(), "junior-build-"));
  fs.writeFileSync(path.join(appRoot, "package.json"), "{}\n");
  const { loadCliEnvFiles } = await import("@/cli/env");
  loadCliEnvFiles(appRoot);
  return { appRoot, originalEnv };
});

import * as profile from "@/chat/sandbox/snapshot/profile";
import { setCachedSnapshot } from "@/chat/sandbox/snapshot/resolve";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { runSnapshotCreate } from "@/cli/snapshot-create";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

afterAll(() => {
  fs.rmSync(appRoot, { force: true, recursive: true });
  for (const key of Object.keys(process.env)) {
    if (!Object.hasOwn(originalEnv, key)) delete process.env[key];
  }
  Object.assign(process.env, originalEnv);
});

describe("junior snapshot create in a Vercel build", () => {
  it("reuses the snapshot that the deployed runtime stored", async () => {
    const current = profile.create(testApp(), SANDBOX_RUNTIME)!;
    await setCachedSnapshot(testApp(), {
      profileHash: current.hash,
      snapshotId: "snap_runtime",
      runtime: SANDBOX_RUNTIME,
      createdAtMs: Date.now(),
      dependencyCount: current.dependencies.length,
      buildDurationMs: 1,
    });
    await testApp().state.close();

    const logs: string[] = [];
    await runSnapshotCreate((line) => logs.push(line));

    const summary = logs.at(-1);
    expect(summary).toContain("cache_hit=true");
    expect(summary).toContain("snapshot_id=snap_runtime");
  });
});
