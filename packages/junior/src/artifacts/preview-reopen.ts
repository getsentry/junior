/**
 * Reopen an artifact's dev preview for a viewer after its sandbox is gone,
 * with no Turn. A queued job clones the artifact in a sandbox of its own as
 * the viewer, applies its draft, installs, and starts the dev server, then
 * points the preview at that sandbox. A Turn that opens the preview again
 * moves it back to the Thread's sandbox.
 */
import { randomUUID } from "node:crypto";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { logException, withSpan } from "@/chat/logging";
import { queueCallback } from "@/chat/queue/callback";
import { ARTIFACT_PREVIEW_REOPEN_QUEUE_TOPIC } from "@/chat/queue/topics";
import {
  ToolInputError,
  toolErrorReason,
} from "@/chat/tool-support/tool-input-error";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import type { QueueMessageMetadata } from "@/queue/contract";
import {
  QUEUE_SIGNATURE_MAX_AGE_MS,
  signQueueMessage,
  verifyQueueMessage,
} from "@/queue/sign";
import { installDependencies, updateArtifactBranch } from "./checkout";
import {
  ARTIFACT_JOB_CHECKOUT_PATH,
  cloneArtifacts,
  createArtifactJobSandbox,
  stopArtifactJobSandbox,
} from "./job-sandbox";
import { serveDevServer } from "./open-preview";
import { artifactToolConfig } from "./tool-support";

const SIGNATURE_CONTEXT = "junior.artifact_preview_reopen_queue.v1";
const SIGNATURE_VERSION = "v1" as const;
// Deliveries that cover a stale running reopen, so a lost job runs again.
const MAX_DELIVERIES = 3;
const RETRY_DELAY_SECONDS = 60;
/**
 * A queued or running reopen whose job stopped without a result after this
 * long failed. It is longer than one queue delivery may run, and than the
 * job's slowest steps: a 5 minute install and a 90 s server start.
 */
const REOPEN_STALE_MS = 10 * 60_000;
// The new sandbox runs this long, and viewing the preview keeps it running.
const SANDBOX_TIMEOUT_MS = 10 * 60_000;

const reopenMessageSchema = z
  .object({
    id: z.string().uuid(),
    slug: z.string().min(1),
    userId: z.string().min(1),
  })
  .strict();

type ReopenMessage = z.output<typeof reopenMessageSchema>;

const reopenSign = {
  context: SIGNATURE_CONTEXT,
  schema: reopenMessageSchema,
  signatureVersion: SIGNATURE_VERSION,
  parts: (message: ReopenMessage) => [message.id, message.slug, message.userId],
};

/** Read a preview's reopen. One whose job stopped long ago reads as failed. */
export function artifactPreviewReopenState(
  row: Pick<
    typeof juniorArtifactPreviews.$inferSelect,
    "reopenStatus" | "reopenUpdatedAt"
  >,
  nowMs = Date.now(),
): "failed" | "in_progress" | undefined {
  if (!row.reopenStatus || !row.reopenUpdatedAt) return undefined;
  if (row.reopenStatus === "failed") return "failed";
  return row.reopenUpdatedAt.getTime() < nowMs - REOPEN_STALE_MS
    ? "failed"
    : "in_progress";
}

/**
 * Queue a reopen of the artifact's preview for `userId`, unless one is
 * queued or running.
 */
export async function requestArtifactPreviewReopen(
  app: Pick<AppContext, "config" | "queue" | "sql">,
  args: { slug: string; userId: string },
): Promise<void> {
  const message = { ...args, id: randomUUID() };
  const nowMs = Date.now();
  const [row] = await app.sql
    .db()
    .update(juniorArtifactPreviews)
    .set({
      reopenId: message.id,
      reopenStatus: "queued",
      reopenUpdatedAt: new Date(nowMs),
    })
    .where(
      and(
        eq(juniorArtifactPreviews.slug, args.slug),
        or(
          isNull(juniorArtifactPreviews.reopenStatus),
          eq(juniorArtifactPreviews.reopenStatus, "failed"),
          lt(
            juniorArtifactPreviews.reopenUpdatedAt,
            new Date(nowMs - REOPEN_STALE_MS),
          ),
        ),
      ),
    )
    .returning({ slug: juniorArtifactPreviews.slug });
  if (!row) return;
  try {
    await app.queue.send(
      ARTIFACT_PREVIEW_REOPEN_QUEUE_TOPIC,
      signQueueMessage(app.config.secrets.juniorSecret, reopenSign, message),
      {
        idempotencyKey: `artifact-preview-reopen_${message.id}`,
        retentionSeconds: QUEUE_SIGNATURE_MAX_AGE_MS / 1000,
      },
    );
  } catch (error) {
    await failReopen(app.sql, message);
    throw error;
  }
}

// Own a queued reopen, or one whose last job stopped long ago. Returns its
// Thread, `running` while another job of it may still run, or undefined
// when a newer reopen or a Turn's preview replaced it.
async function claimReopen(
  db: JuniorSqlDatabase,
  message: ReopenMessage,
  nowMs = Date.now(),
): Promise<{ conversationId: string } | "running" | undefined> {
  const mine = and(
    eq(juniorArtifactPreviews.slug, message.slug),
    eq(juniorArtifactPreviews.reopenId, message.id),
  );
  const [claimed] = await db
    .db()
    .update(juniorArtifactPreviews)
    .set({ reopenStatus: "running", reopenUpdatedAt: new Date(nowMs) })
    .where(
      and(
        mine,
        or(
          eq(juniorArtifactPreviews.reopenStatus, "queued"),
          and(
            eq(juniorArtifactPreviews.reopenStatus, "running"),
            lt(
              juniorArtifactPreviews.reopenUpdatedAt,
              new Date(nowMs - REOPEN_STALE_MS),
            ),
          ),
        ),
      ),
    )
    .returning({ conversationId: juniorArtifactPreviews.conversationId });
  if (claimed) return claimed;
  const [current] = await db
    .db()
    .select({ status: juniorArtifactPreviews.reopenStatus })
    .from(juniorArtifactPreviews)
    .where(mine);
  return current?.status === "running" ? "running" : undefined;
}

async function failReopen(
  db: JuniorSqlDatabase,
  message: Pick<ReopenMessage, "id" | "slug">,
): Promise<void> {
  await db
    .db()
    .update(juniorArtifactPreviews)
    .set({ reopenStatus: "failed", reopenUpdatedAt: new Date() })
    .where(
      and(
        eq(juniorArtifactPreviews.slug, message.slug),
        eq(juniorArtifactPreviews.reopenId, message.id),
      ),
    );
}

/** Create the HTTP route for artifact preview reopen jobs. */
export function createVercelArtifactPreviewReopenCallback(
  app: AppContext,
): (request: Request) => Promise<Response> {
  return queueCallback<ReopenMessage>(app, {
    maxDeliveries: MAX_DELIVERIES,
    onRejected: (reason, metadata, error) =>
      logException(error, "artifact.preview_reopen.rejected", {
        "app.queue.delivery_count": metadata.deliveryCount,
        "app.queue.message_id": metadata.messageId,
        "app.queue.reject_reason": reason,
      }),
    retryDelaySeconds: () => RETRY_DELAY_SECONDS,
    run: (message, metadata) =>
      processArtifactPreviewReopen(app, message, metadata),
    verify: (value) =>
      verifyQueueMessage(app.config.secrets.juniorSecret, reopenSign, value),
  }).create();
}

/**
 * Run one delivery of a reopen job. A delivery whose reopen another job may
 * still run throws, so the queue tries it again after that one stops.
 */
async function processArtifactPreviewReopen(
  app: AppContext,
  message: ReopenMessage,
  metadata: Pick<QueueMessageMetadata, "createdAt" | "deliveryCount">,
): Promise<void> {
  const claimed = await claimReopen(app.sql, message);
  if (claimed === "running") {
    throw new Error(
      "Another job of this artifact preview reopen may still run",
    );
  }
  if (!claimed) return;
  const attributes = { "app.artifact.slug": message.slug };
  try {
    await withSpan(
      "artifact.preview_reopen",
      "artifact.preview_reopen",
      { conversationId: claimed.conversationId },
      async (setSpanAttributes) => {
        try {
          const outcome = await reopenPreview(app, {
            ...message,
            conversationId: claimed.conversationId,
          });
          setSpanAttributes({ "app.artifact.preview_reopen.outcome": outcome });
        } catch (error) {
          setSpanAttributes({
            "app.artifact.preview_reopen.outcome": "failed",
            "app.tool_error.reason": toolErrorReason(error),
          });
          throw error;
        }
      },
      {
        ...attributes,
        "app.artifact.preview_reopen.queue_wait_ms":
          Date.now() - metadata.createdAt.getTime(),
        "app.queue.delivery_count": metadata.deliveryCount,
      },
    );
  } catch (error) {
    // A step that the agent could fix, such as a conflict, is no Junior
    // failure.
    if (!(error instanceof ToolInputError)) {
      logException(error, "artifact.preview_reopen.failed", attributes);
    }
    await failReopen(app.sql, message);
  }
}

// Bring the preview up in a new sandbox. Returns `replaced` when a Turn
// opened the preview meanwhile, so the new sandbox is not needed.
async function reopenPreview(
  app: AppContext,
  message: ReopenMessage & { conversationId: string },
): Promise<"reopened" | "replaced"> {
  const config = artifactToolConfig(app);
  if (!config) throw new Error("Artifacts are not configured");
  const { sandbox, user } = await createArtifactJobSandbox(app, {
    auditKind: "artifact_preview_reopen",
    conversationId: message.conversationId,
    repository: config.repository,
    timeoutMs: SANDBOX_TIMEOUT_MS,
    userId: message.userId,
  });
  let kept = false;
  try {
    await cloneArtifacts(sandbox, config.repository);
    const checkout = {
      app,
      conversationId: message.conversationId,
      ...config,
      resolveUser: async () => ({
        id: user.id,
        name: user.displayName ?? user.email,
      }),
      runActorCommand: sandbox.runActorCommand.bind(sandbox),
      workspace: sandbox.workspace,
    };
    const cwd = ARTIFACT_JOB_CHECKOUT_PATH;
    await updateArtifactBranch(checkout, cwd, message.slug, {
      applyDraft: true,
    });
    await installDependencies(checkout, cwd);
    const sandboxId = sandbox.sandboxRef()?.id;
    if (!sandboxId) throw new Error("The reopen's sandbox has no id");
    const session = await app.sandboxProvider.getSession({ name: sandboxId });
    // The dev server runs the draft's code, so the person's credentials
    // leave the sandbox before it starts.
    await session.update({ networkPolicy: "allow-all" });
    const createPreview = session.createPreview?.bind(session);
    if (!createPreview) throw new Error("The sandbox serves no previews");
    const upstreamUrl = await serveDevServer(
      app,
      { createPreview, workspace: session },
      { cwd, domain: config.domain, sandboxId, slug: message.slug },
    );
    const [moved] = await app.sql
      .db()
      .update(juniorArtifactPreviews)
      .set({
        checkoutPath: cwd,
        reopenId: null,
        reopenStatus: null,
        reopenUpdatedAt: null,
        sandboxId,
        updatedAt: new Date(),
        upstreamUrl,
      })
      .where(
        and(
          eq(juniorArtifactPreviews.slug, message.slug),
          eq(juniorArtifactPreviews.reopenId, message.id),
        ),
      )
      .returning({ slug: juniorArtifactPreviews.slug });
    kept = Boolean(moved);
    return kept ? "reopened" : "replaced";
  } finally {
    sandbox.close();
    if (!kept) {
      await stopArtifactJobSandbox(
        app,
        sandbox.sandboxRef()?.id,
        "artifact.preview_reopen.sandbox_stop_failed",
      );
    }
  }
}
