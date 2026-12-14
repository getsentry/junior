/**
 * The job of a publish that a person asks for from an artifact's dev
 * preview. It publishes the artifact's draft on origin from a sandbox of its
 * own, as that person, so the Thread's sandbox and its Turn stay untouched.
 */
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { logException, withSpan } from "@/chat/logging";
import { queueCallback } from "@/chat/queue/callback";
import { ARTIFACT_PUBLISH_QUEUE_TOPIC } from "@/chat/queue/topics";
import {
  ToolInputError,
  toolErrorReason,
} from "@/chat/tool-support/tool-input-error";
import type { QueueMessageMetadata } from "@/queue/contract";
import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  signQueueMessage,
  verifyQueueMessage,
} from "@/queue/sign";
import {
  ARTIFACT_JOB_CHECKOUT_PATH,
  cloneArtifacts,
  createArtifactJobSandbox,
  stopArtifactJobSandbox,
} from "./job-sandbox";
import { publishArtifactCheckout } from "./publish";
import {
  ARTIFACT_PUBLISH_STALE_MS,
  claimArtifactPublish,
  finishArtifactPublish,
  type ArtifactPublishRequest,
} from "./publish-store";
import { artifactToolConfig } from "./tool-support";

const SIGNATURE_CONTEXT = "junior.artifact_publish_queue.v1";
const SIGNATURE_VERSION = "v1" as const;
// Deliveries that cover a stale running publish, so a lost job runs again.
const MAX_DELIVERIES = 5;
const RETRY_DELAY_SECONDS = 180;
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

/** Queue the job of a requested publish. */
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

/** Create the HTTP route for artifact publish jobs. */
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

// What the person who clicked Publish reads when it fails.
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

/**
 * Run one delivery of a publish job. A delivery whose publish another job
 * may still run throws, so the queue tries it again after that one stops.
 */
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
    // A step that the agent could fix is not a Junior failure.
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
  // The commits and pushes are the person's, as in a Turn of theirs.
  const { sandbox, user } = await createArtifactJobSandbox(app, {
    auditKind: "artifact_publish",
    conversationId: request.conversationId,
    repository: config.repository,
    timeoutMs: ARTIFACT_PUBLISH_STALE_MS,
    userId: request.requestedByUserId,
  });
  try {
    await cloneArtifacts(sandbox, config.repository);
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
        cwd: ARTIFACT_JOB_CHECKOUT_PATH,
        message: COMMIT_MESSAGE,
        slug: request.slug,
      },
    );
  } finally {
    sandbox.close();
    // The sandbox exists only for this publish.
    await stopArtifactJobSandbox(
      app,
      sandbox.sandboxRef()?.id,
      "artifact.publish_job.sandbox_stop_failed",
    );
  }
}
