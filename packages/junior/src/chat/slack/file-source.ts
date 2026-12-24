import type { SlackAdapter } from "@chat-adapter/slack";
import type { BaseContext } from "@/base-context";
import type { SlackFileSource } from "@/chat/attachments/context";
import {
  downloadPrivateSlackFile,
  streamPrivateSlackFile,
} from "@/chat/slack/client";

export function createSlackFileSource(
  app: Pick<BaseContext, "config"> & { slackAdapter: () => SlackAdapter },
): SlackFileSource {
  return {
    open: async (url) => await streamPrivateSlackFile(app, url),
    restore(file) {
      const attachment = app.slackAdapter().rehydrateAttachment(file);
      const { url } = attachment;
      return attachment.fetchData || !url
        ? attachment
        : {
            ...attachment,
            fetchData: async () => await downloadPrivateSlackFile(app, url),
          };
    },
  };
}
