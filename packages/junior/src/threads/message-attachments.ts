import { matchSlackAttachments } from "@/chat/attachments/slack-records";
import type { ThreadEvent } from "@/threads/history";
import type { MessageAttachment } from "@/chat/attachments/input";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  legacyImageFileIds,
  type StoredMessageMeta,
} from "@/threads/message-meta";

export type SlackFiles = ReadonlyMap<string, MessageAttachment>;

export async function loadSlackFiles(
  db: JuniorSqlDatabase,
  threadId: string,
  metas: ReadonlyArray<StoredMessageMeta | undefined>,
): Promise<SlackFiles> {
  const attachments = await matchSlackAttachments({
    db,
    threadId,
    providerIds: [...new Set(metas.flatMap(slackFileIds))],
  });
  return new Map(
    attachments.flatMap(({ providerId, ...attachment }) =>
      providerId ? [[providerId, attachment] as const] : [],
    ),
  );
}

export function readMessageFiles(
  meta: StoredMessageMeta | undefined,
  slackFiles: SlackFiles,
): { files: MessageAttachment[]; missing: number } {
  const ids = slackFileIds(meta);
  const matched = ids.flatMap((id) => slackFiles.get(id) ?? []);
  return {
    files: [...(meta?.attachments ?? []), ...matched],
    missing: ids.length - matched.length,
  };
}

export async function hydrateMessageAttachments(
  db: JuniorSqlDatabase,
  threadId: string,
  events: ThreadEvent[],
): Promise<void> {
  const messages = events.flatMap((event) =>
    event.data.type === "message" ? [event.data] : [],
  );
  const slackFiles = await loadSlackFiles(
    db,
    threadId,
    messages.map(({ meta }) => meta),
  );
  for (const message of messages) {
    const { files } = readMessageFiles(message.meta, slackFiles);
    if (files.length) message.meta = { ...message.meta, attachments: files };
  }
}

function slackFileIds(meta: StoredMessageMeta | undefined): string[] {
  return meta?.slackFileIds ?? legacyImageFileIds(meta) ?? [];
}
