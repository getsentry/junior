import type { BaseContext } from "@/base-context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type { PluginsContext } from "@/chat/plugins/context";
import { collectAttachmentGarbage } from "@/chat/attachments/store";
import { collectAttachmentUploadGarbage } from "@/chat/attachments/uploads";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { logException, logInfo, withLogContext } from "@/chat/logging";
import { purgeThreadTree, selectExpiredRoots } from "@/threads/actions/purge";

const DAY_MS = 24 * 60 * 60 * 1000;

export const CONTENT_RETENTION_MS = {
  public: 90 * DAY_MS,
  private: 14 * DAY_MS,
} as const;

const RETENTION_BATCH_LIMIT = 200;

export interface RetentionPurgeResult {
  attachments: number;
  scanned: number;
  purged: number;
  failed: number;
  conversations: number;
}

export async function runRetentionPurge(
  app: CoreHooksContext &
    Pick<BaseContext, "sql"> &
    Pick<PluginsContext, "plugins">,
  args: {
    attachmentStorage?: AttachmentStorage;
    nowMs: number;
    limit?: number;
  },
): Promise<RetentionPurgeResult> {
  const limit = args.limit ?? RETENTION_BATCH_LIMIT;
  const startedAtMs = Date.now();
  const roots = await selectExpiredRoots(app, {
    nowMs: args.nowMs,
    publicWindowMs: CONTENT_RETENTION_MS.public,
    privateWindowMs: CONTENT_RETENTION_MS.private,
    limit,
  });
  let purged = 0;
  let failed = 0;
  let threads = 0;
  /* oxlint-disable no-await-in-loop -- Purge one tree at a time to bound database load. */
  for (const root of roots) {
    await withLogContext({ threadId: root.threadId }, async () => {
      try {
        const result = await purgeThreadTree(app, {
          rootThreadId: root.threadId,
          nowMs: args.nowMs,
          retention: {
            publicWindowMs: CONTENT_RETENTION_MS.public,
            privateWindowMs: CONTENT_RETENTION_MS.private,
          },
        });
        if (result.purged) {
          purged += 1;
          threads += result.conversations;
        }
      } catch (error) {
        failed += 1;
        logException(error, "retention.purge.tree.failed");
      }
    });
  }
  /* oxlint-enable no-await-in-loop */
  const attachmentResult = args.attachmentStorage
    ? await collectAttachmentGarbage({
        db: app.sql,
        nowMs: args.nowMs,
        storage: args.attachmentStorage,
      })
    : { deleted: 0 };
  const uploadResult = args.attachmentStorage
    ? await collectAttachmentUploadGarbage({
        db: app.sql,
        nowMs: args.nowMs,
        storage: args.attachmentStorage,
      })
    : { deleted: 0 };
  for (const { coreHooks } of app.coreRegistrations) {
    // oxlint-disable-next-line no-await-in-loop -- Delete for one feature at a time to bound database load.
    await coreHooks?.retention?.deleteExpired(app.sql.db(), args.nowMs);
  }
  logInfo("retention.purge.completed", {
    "app.retention.attachments": attachmentResult.deleted,
    "app.retention.attachment_uploads": uploadResult.deleted,
    "app.retention.scanned": roots.length,
    "app.retention.purged": purged,
    "app.retention.failed": failed,
    "app.retention.conversations": threads,
    "app.retention.duration_ms": Date.now() - startedAtMs,
  });
  return {
    scanned: roots.length,
    purged,
    failed,
    conversations: threads,
    attachments: attachmentResult.deleted,
  };
}

export async function purgeThread(
  app: CoreHooksContext &
    Pick<BaseContext, "sql"> &
    Pick<PluginsContext, "plugins">,
  threadId: string,
  opts: { nowMs?: number } = {},
): Promise<void> {
  await purgeThreadTree(app, {
    rootThreadId: threadId,
    scrubMetadataFromRootVisibility: true,
    nowMs: opts.nowMs ?? Date.now(),
  });
}
