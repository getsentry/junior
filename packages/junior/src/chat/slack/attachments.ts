import type { Attachment } from "chat";
import { MAX_ATTACHMENT_BYTES } from "@/chat/attachments/input";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  AttachmentSourceUnavailableError,
  type ReadAttachmentSource,
} from "@/chat/attachments/source";
import {
  readPrivateSlackFile,
  streamPrivateSlackFile,
} from "@/chat/slack/client";
import { SlackActionError } from "@/chat/slack-format/action-error";
import { storeAttachment, type AttachmentFile } from "@/chat/attachments/store";
import { getSlackFileId } from "@/chat/slack-format/file-id";
import { parseSlackTeamId } from "@/chat/slack-format/ids";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { logWarn } from "@/chat/logging";
import { mapBounded } from "@/fan-out";
import type { AppContext } from "@/app/context-types";

export async function storeSlackFile(
  app: Pick<AppContext, "sql">,
  args: {
    threadId: string;
    file: AttachmentFile;
    storage: AttachmentStorage;
  },
): Promise<string | undefined> {
  try {
    const stored = await storeAttachment({
      threadId: args.threadId,
      db: app.sql,
      file: args.file,
      storage: args.storage,
    });
    return stored.id;
  } catch (error) {
    logWarn("attachment.storage.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
      "app.file.mime_type": args.file.mimeType,
      "file.name": args.file.filename,
    });
    return undefined;
  }
}

export async function listSlackFiles(
  app: Pick<AppContext, "attachmentStorage" | "sql">,
  threadId: string,
  attachments: readonly Attachment[],
): Promise<void> {
  await mapBounded(attachments, async (attachment) => {
    const id = getSlackFileId(attachment);
    const { mimeType, name, size } = attachment;
    if (!id || !size || size > MAX_ATTACHMENT_BYTES) return;
    await storeSlackFile(app, {
      threadId,
      file: {
        bytes: size,
        deferred: true,
        filename: name ?? "attachment",
        mimeType: mimeType ?? "application/octet-stream",
        source: { id, provider: "slack" },
      },
      storage: app.attachmentStorage,
    });
  });
}

export function slackAttachmentSourceReader(
  app: Pick<AppContext, "config">,
): ReadAttachmentSource {
  return async (source) => {
    const unavailable = (cause?: unknown) =>
      new AttachmentSourceUnavailableError(
        "The Slack file was deleted, or this app can no longer access it.",
        { cause },
      );
    if (source.provider !== "slack") throw unavailable();
    const file = await readPrivateSlackFile(app, source.id);
    if (!file) throw unavailable();
    return {
      bytes: file.bytes,
      open: async () => {
        try {
          return await streamPrivateSlackFile(app, file.url);
        } catch (error) {
          if (
            error instanceof SlackActionError &&
            (error.code === "not_found" || error.statusCode === 403)
          ) {
            throw unavailable(error);
          }
          throw error;
        }
      },
    };
  };
}

export function slackAttachmentSource(
  app: Pick<AppContext, "config" | "slackAdapter" | "state">,
  tenant: { provider: string; providerTenantId: string },
): ReadAttachmentSource | undefined {
  const teamId =
    tenant.provider === "slack"
      ? parseSlackTeamId(tenant.providerTenantId)
      : undefined;
  if (!teamId) return undefined;
  const readSource = slackAttachmentSourceReader(app);
  const run = <T>(task: () => Promise<T>) =>
    runWithSlackInstallation(app, {
      adapter: app.slackAdapter(),
      installation: { teamId },
      task,
    });
  return async (source) => {
    const file = await run(() => readSource(source));
    return { bytes: file.bytes, open: () => run(file.open) };
  };
}
