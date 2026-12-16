import { downloadPrivateSlackFile } from "@/chat/slack/client";
import type { AppContext } from "@/app/context-types";

export function rehydrateAttachmentFetchers(
  app: Pick<AppContext, "config">,
  message: {
    attachments: Array<{ fetchData?: unknown; url?: string }>;
  },
): void {
  for (const attachment of message.attachments) {
    if (!attachment.fetchData && attachment.url) {
      attachment.fetchData = () =>
        downloadPrivateSlackFile(app, attachment.url as string);
    }
  }
}
