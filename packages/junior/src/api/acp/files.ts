import type { BaseContext } from "@/base-context";
import { getThreadAttachmentLink } from "@/chat/dashboard-link";
import type { ThreadEvent } from "@/threads/history";
import type { TimedMessage } from "./questions";

export function fileMessages(
  app: Pick<BaseContext, "config">,
  threadId: string,
  event: ThreadEvent,
): TimedMessage[] {
  if (event.data.type !== "attachments_delivered") return [];
  return [
    {
      createdAtMs: event.createdAtMs,
      id: `files:${event.seq}`,
      role: "assistant",
      text: event.data.attachments
        .map(({ filename, id }) => {
          const label = filename.replace(/[[\]\\]/g, "\\$&");
          const url = getThreadAttachmentLink(app, threadId, id);
          return url ? `[${label}](${url})` : label;
        })
        .join("\n\n"),
    },
  ];
}
