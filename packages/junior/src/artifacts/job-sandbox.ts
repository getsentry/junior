/**
 * The sandbox of an artifact job that a person asks for from the dashboard,
 * with no Turn. It runs the job's commands as that person, so the Thread's
 * sandbox and its Turn stay untouched.
 */
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { credentialContextForActor } from "@/chat/credentials/context";
import { logException } from "@/chat/logging";
import { createPluginHookRunner } from "@/chat/plugins/hooks/runner";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import { createSandbox, type SandboxAccess } from "@/chat/sandbox/sandbox";
import { juniorUsers } from "@/db/schema/users";
import { webActorFromUser } from "@/threads/web-input";
import { logTail, runArtifactStep } from "./checkout";
import { GIT_TIMEOUT_MS } from "./tool-support";

/** Where a job's sandbox clones the artifacts repository. */
export const ARTIFACT_JOB_CHECKOUT_PATH = `${SANDBOX_WORKSPACE_ROOT}/junior-artifacts`;

/**
 * Create a sandbox that runs commands as `userId`, with the plugins' env,
 * as in a Turn of theirs. Only the artifacts repository's host gets their
 * credentials, because the job runs the artifact's code.
 */
export async function createArtifactJobSandbox(
  app: AppContext,
  args: {
    auditKind: string;
    conversationId: string;
    repository: string;
    timeoutMs: number;
    userId: string;
  },
) {
  const [user] = await app.sql
    .db()
    .select({
      displayName: juniorUsers.displayName,
      email: juniorUsers.primaryEmail,
      id: juniorUsers.id,
    })
    .from(juniorUsers)
    .where(eq(juniorUsers.id, args.userId));
  if (!user)
    throw new Error("The person who asked for the artifact job is gone");
  const actor = webActorFromUser({
    ...user,
    displayName: user.displayName ?? undefined,
  });
  const hooks = createPluginHookRunner(app, { actor });
  const sandbox = createSandbox(app, {
    actorCommandEnv: () => hooks.commandEnv(),
    conversationId: args.conversationId,
    credentialAuditSource: { kind: args.auditKind },
    credentialEgress: credentialContextForActor(actor),
    credentialHosts: [new URL(args.repository).host],
    prepare: (workspace) => hooks.prepareSandbox(workspace),
    referenceFiles: [],
    skills: [],
    timeoutMs: args.timeoutMs,
    traceContext: { conversationId: args.conversationId },
  });
  return { sandbox, user };
}

/** Stop a job's sandbox. A failed stop is logged as `event`. */
export async function stopArtifactJobSandbox(
  app: Pick<AppContext, "sandboxProvider">,
  name: string | undefined,
  event:
    | "artifact.preview_reopen.sandbox_stop_failed"
    | "artifact.publish_job.sandbox_stop_failed",
): Promise<void> {
  if (!name) return;
  try {
    await (await app.sandboxProvider.getSession({ name })).stop();
  } catch (error) {
    logException(error, event);
  }
}

/** Clone the artifacts repository's default branch, shallow, as the person. */
export async function cloneArtifacts(
  sandbox: Pick<SandboxAccess, "runActorCommand">,
  repository: string,
): Promise<void> {
  const clone = await runArtifactStep(
    (input) => sandbox.runActorCommand(input),
    "clone",
    {
      args: [
        "clone",
        "--quiet",
        "--depth=1",
        "--",
        repository,
        ARTIFACT_JOB_CHECKOUT_PATH,
      ],
      cmd: "git",
      cwd: SANDBOX_WORKSPACE_ROOT,
      timeoutMs: GIT_TIMEOUT_MS,
    },
  );
  if (clone.exitCode !== 0) {
    throw new Error(
      `Cloning the artifacts repository failed: ${logTail(clone)}`,
    );
  }
}
