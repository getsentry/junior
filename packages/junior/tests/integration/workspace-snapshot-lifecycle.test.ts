import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import { createSandboxRuntime } from "@/chat/sandbox/session";
import { ingestEvent } from "@/chat/events/delivery/ingest";
import { SYSTEM_AUTHOR } from "@/chat/identities/trust";
import { processWorkspaceSnapshotJob } from "@/workspaces/snapshot-job-runner";
import { hash as workspaceProfileHash } from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { loadSnapshotsForProfile } from "@/chat/sandbox/snapshot/store";
import { createWorkspace, getWorkspace } from "@/chat/sandbox/workspaces/store";
import type { Workspace } from "@/chat/sandbox/workspaces/types";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

const MARKER_PATH = `${SANDBOX_WORKSPACE_ROOT}/marker/setup.txt`;
const LIVE_TEST_TIMEOUT_MS = 10 * 60 * 1000;

function sandboxCredentialsReady(): boolean {
  if (process.env["VERCEL_OIDC_TOKEN"]?.trim()) return true;
  return Boolean(
    process.env["VERCEL_TOKEN"]?.trim() &&
    process.env["VERCEL_TEAM_ID"]?.trim() &&
    process.env["VERCEL_PROJECT_ID"]?.trim(),
  );
}

function setupScript(): string {
  return [
    "set -euo pipefail",
    `mkdir -p "${SANDBOX_WORKSPACE_ROOT}/marker"`,
    `printf '%s\\n' 'ready' > "${MARKER_PATH}"`,
  ].join("\n");
}

function profileHash(workspace: Workspace): string {
  const hash = workspaceProfileHash(testApp(), SANDBOX_RUNTIME, workspace);
  if (!hash) throw new Error(`Workspace ${workspace.name} has no profile`);
  return hash;
}

describe.skipIf(!sandboxCredentialsReady())(
  "Workspace snapshot lifecycle",
  () => {
    const builderNames: string[] = [];

    beforeEach(async () => {
      await testApp().state.connect();
    });

    afterEach(async () => {
      await testApp().sandboxProvider.deleteWorkspaceSnapshotBuilders(
        builderNames.splice(0),
      );
    });

    it(
      "builds a snapshot on the job path and boots it through switch/acquire",
      async () => {
        const workspace = await createWorkspace(testApp(), {
          name: `snapshot-lifecycle-${randomUUID()}`,
          setupScript: setupScript(),
          repos: [],
        });
        const workspaceId = workspace.id;
        const hash = profileHash(workspace);

        await processWorkspaceSnapshotJob(
          testApp(),
          {
            workspaceId,
            profileHash: hash,
          },
          {
            publishEvent: (event) =>
              ingestEvent(testApp(), event, { author: SYSTEM_AUTHOR }),
          },
        );

        const state = await loadSnapshotsForProfile(
          testApp().sql.db(),
          workspaceId,
          hash,
        );
        expect(state.build).toBeNull();
        expect(state.ready?.id).toBeTruthy();

        const runtime = createSandboxRuntime(testApp(), {
          workspace: (await getWorkspace(
            testApp(),
            testApp().sql.db(),
            workspaceId,
          ))!,
          skills: [],
          referenceFiles: [],
        });
        try {
          const session = await runtime.acquire();
          try {
            expect(runtime.sandboxRef()).toMatchObject({
              profileHash: state.ready?.profileHash,
              workspaceId,
            });

            const marker = await session.runCommand({
              cmd: "cat",
              args: [MARKER_PATH],
            });
            expect(marker).toMatchObject({ exitCode: 0, stdout: "ready\n" });
          } finally {
            await session.stop().catch(() => undefined);
          }
        } finally {
          runtime.close();
        }
      },
      LIVE_TEST_TIMEOUT_MS,
    );
  },
);
