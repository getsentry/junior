import type { SlackAdapter } from "@chat-adapter/slack";
import { logError, logWarn, setSpanAttributes } from "@/chat/logging";
import {
  getSlackApiErrorCode,
  isSlackTitlePermissionError,
} from "@/chat/slack/errors";
import { isDmChannel } from "@/chat/slack-format/ids";

const projectedAssistantTitles = new Set<string>();

function assistantTitleKey(channelId: string, threadTs: string): string {
  return `${channelId}:${threadTs}`;
}

export function resetAssistantTitleProjectionForTests(): void {
  projectedAssistantTitles.clear();
}

export async function maybeSyncAssistantTitle(args: {
  channelId?: string | undefined;
  getSlackAdapter: () => Pick<SlackAdapter, "setAssistantTitle">;
  threadTs?: string | undefined;
  title: string;
}): Promise<void> {
  const channelId = args.channelId;
  const threadTs = args.threadTs;
  if (!channelId || !threadTs || !isDmChannel(channelId)) {
    return;
  }

  const key = assistantTitleKey(channelId, threadTs);
  if (projectedAssistantTitles.has(key)) {
    return;
  }
  projectedAssistantTitles.add(key);

  try {
    await args
      .getSlackAdapter()
      .setAssistantTitle(channelId, threadTs, args.title);
  } catch (error) {
    const slackErrorCode = getSlackApiErrorCode(error);
    if (isSlackTitlePermissionError(error)) {
      const assistantTitleErrorAttributes = {
        "app.slack.assistant_title.outcome": "permission_denied",
        ...(slackErrorCode
          ? {
              "app.slack.assistant_title.error_code": slackErrorCode,
            }
          : undefined),
      };
      setSpanAttributes(assistantTitleErrorAttributes);
      logError(
        "thread.title.generation_permission.denied",
        assistantTitleErrorAttributes,
      );
      return;
    }
    projectedAssistantTitles.delete(key);
    logWarn("thread.title.slack_update.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
  }
}
