import { eq } from "drizzle-orm";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { credentialContextForActor } from "@/chat/credentials/context";
import { logException, withSpan } from "@/chat/logging";
import { createPluginHookRunner } from "@/chat/plugins/hooks/runner";
import { queueCallback } from "@/chat/queue/callback";
import { ARTIFACT_PUBLISH_QUEUE_TOPIC } from "@/chat/queue/topics";
import { SANDBOX_WORKSPACE_ROOT } from "@/chat/sandbox/paths";
import { createSandbox } from "@/chat/sandbox/sandbox";
import {
  ToolInputError,
  toolErrorReason,
} from "@/chat/tool-support/tool-input-error";
import { juniorUsers } from "@/db/schema/users";
import type { QueueMessageMetadata } from "@/queue/contract";
import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  signQueueMessage,
  verifyQueueMessage,
} from "@/queue/sign";
import { webActorFromUser } from "@/threads/web-input";
import { logTail, runArtifactStep } from "./checkout";
import { publishArtifactCheckout } from "./publish";
import {
  ARTIFACT_PUBLISH_STALE_MS,
  claimArtifactPublish,
  finishArtifactPublish,
  type ArtifactPublishRequest,
} from "./publish-store";
import { artifactToolConfig, GIT_TIMEOUT_MS } from "./tool-support";

const SIGNATURE_CONTEXT = "junior.artifact_publish_queue.v1";
const SIGNATURE_VERSION = "v1" as const;
const MAX_DELIVERIES = 5;
const RETRY_DELAY_SECONDS = 180;
const CHECKOUT_PATH = `${SANDBOX_WORKSPACE_ROOT}/junior-artifacts`;
const COMMIT_MESSAGE = "Publish changes from the dev preview";

const artifactPublishJobMessageSchema = z
  .object({ id: z.string().uuid(), slug: z.string().min(1) })
  .strict();

type ArtifactPublishJobMessage = z.output<
  typeof artifactPublishJobMessageSchema
>;

const artifactPublishJobSign = {
  context: SIGNATURE_CONTEXT,
  schema: artifactPublishJobMessageSchema,
  signatureVersion: SIGNATURE_VERSION,
  parts: (message: ArtifactPublishJobMessage) => [message.id, message.slug],
};

export async function sendArtifactPublishJob(
  app: Pick<AppContext, "config" | "queue">,
  request: Pick<ArtifactPublishRequest, "id" | "slug">,
): Promise<void> {
  const message = { id: request.id, slug: request.slug };
  await app.queue.send(
    ARTIFACT_PUBLISH_QUEUE_TOPIC,
    signQueueMessage(
      app.config.secrets.juniorSecret,
      artifactPublishJobSign,
      message,
    ),
    {
      idempotencyKey: `artifact-publish_${request.id}`,
      retentionSeconds: QUEUE_SIGNATURE_MAX_AGE_MS / 1000,
    },
  );
}

export function createVercelArtifactPublishJobCallback(
  app: AppContext,
): (request: Request) => Promise<Response> {
  return queueCallback<ArtifactPublishJobMessage>(app, {
    maxDeliveries: MAX_DELIVERIES,
    onRejected: (reason, metadata, error) =>
      logException(error, "artifact.publish_job.rejected", {
        "app.queue.delivery_count": metadata.deliveryCount,
        "app.queue.message_id": metadata.messageId,
        "app.queue.reject_reason": reason,
      }),
    retryDelaySeconds: () => RETRY_DELAY_SECONDS,
    run: (message, metadata) =>
      processArtifactPublishJob(app, message, metadata),
    verify: (value) =>
      verifyQueueMessage(
        app.config.secrets.juniorSecret,
        artifactPublishJobSign,
        value,
      ),
  }).create();
}

function failureMessage(botName: string, error: unknown): string {
  const reason = error instanceof ToolInputError ? error.reason : undefined;
  switch (reason) {
    case "artifact_checks_failed":
      return `The changes didn't pass the checks, so nothing was published. Ask ${botName} to fix them.`;
    case "artifact_build_failed":
      return `The changes didn't build, so nothing was published. Ask ${botName} to fix them.`;
    case "artifact_draft_conflict":
    case "artifact_merge_conflict":
      return `The changes conflict with newer changes. Ask ${botName} to publish them.`;
    case "artifact_publish_stale":
      return "A newer version was published meanwhile. Try again.";
    default:
      return `Publishing didn't finish. Try again, or ask ${botName} to publish.`;
  }
}

export async function processArtifactPublishJob(
  app: AppContext,
  message: ArtifactPublishJobMessage,
  metadata: Pick<QueueMessageMetadata, "createdAt" | "deliveryCount">,
): Promise<void> {
  const claimed = await claimArtifactPublish(app.sql, message);
  if (claimed === "running") {
    throw new Error("Another job of this artifact publish may still run");
  }
  if (!claimed) return;
  const attributes = { "app.artifact.slug": claimed.slug };
  try {
    await withSpan(
      "artifact.publish_job",
      "artifact.publish_job",
      { conversationId: claimed.conversationId },
      async (setSpanAttributes) => {
        try {
          await publishDraft(app, claimed);
          setSpanAttributes({ "app.artifact.publish.outcome": "published" });
        } catch (error) {
          setSpanAttributes({
            "app.artifact.publish.outcome": "failed",
            "app.tool_error.reason": toolErrorReason(error),
          });
          throw error;
        }
      },
      {
        ...attributes,
        "app.artifact.publish.queue_wait_ms":
          Date.now() - metadata.createdAt.getTime(),
        "app.queue.delivery_count": metadata.deliveryCount,
      },
    );
    await finishArtifactPublish(app.sql, claimed, { status: "published" });
  } catch (error) {
    if (!(error instanceof ToolInputError)) {
      logException(error, "artifact.publish_job.failed", attributes);
    }
    await finishArtifactPublish(app.sql, claimed, {
      error: failureMessage(app.config.bot.name, error),
      status: "failed",
    });
  }
}

async function publishDraft(
  app: AppContext,
  request: ArtifactPublishRequest,
): Promise<void> {
  const config = artifactToolConfig(app);
  if (!config) throw new Error("Artifacts are not configured");
  const [user] = await app.sql
    .db()
    .select({
      displayName: juniorUsers.displayName,
      email: juniorUsers.primaryEmail,
      id: juniorUsers.id,
    })
    .from(juniorUsers)
    .where(eq(juniorUsers.id, request.requestedByUserId));
  if (!user) throw new Error("The person who asked to publish is gone");
  const actor = webActorFromUser({
    ...user,
    displayName: user.displayName ?? undefined,
  });
  const hooks = createPluginHookRunner(app, { actor });
  const sandbox = createSandbox(app, {
    actorCommandEnv: () => hooks.commandEnv(),
    conversationId: request.conversationId,
    credentialAuditSource: { kind: "artifact_publish" },
    credentialEgress: credentialContextForActor(actor),
    credentialHosts: [new URL(config.repository).host],
    prepare: (workspace) => hooks.prepareSandbox(workspace),
    referenceFiles: [],
    skills: [],
    timeoutMs: ARTIFACT_PUBLISH_STALE_MS,
    traceContext: { conversationId: request.conversationId },
  });
  try {
    const clone = await runArtifactStep(
      (input) => sandbox.runActorCommand(input),
      "clone",
      {
        args: [
          "clone",
          "--quiet",
          "--depth=1",
          "--",
          config.repository,
          CHECKOUT_PATH,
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
    await publishArtifactCheckout(
      {
        app,
        conversationId: request.conversationId,
        ...config,
        resolveUser: async () => ({
          id: user.id,
          name: user.displayName ?? user.email,
        }),
        runActorCommand: (input) => sandbox.runActorCommand(input),
        storage: app.attachmentStorage,
        workspace: sandbox.workspace,
      },
      {
        applyDraft: true,
        cwd: CHECKOUT_PATH,
        message: COMMIT_MESSAGE,
        slug: request.slug,
      },
    );
  } finally {
    sandbox.close();
    await stopSandbox(app, sandbox.sandboxRef()?.id);
  }
}

async function stopSandbox(
  app: Pick<AppContext, "sandboxProvider">,
  name: string | undefined,
): Promise<void> {
  if (!name) return;
  try {
    await (await app.sandboxProvider.getSession({ name })).stop();
  } catch (error) {
    logException(error, "artifact.publish_job.sandbox_stop_failed");
  }
}
