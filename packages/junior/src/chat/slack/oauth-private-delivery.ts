import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import type {
  OAuthAuthorizationRequest,
  PrivateDeliveryResult,
} from "@/chat/oauth-authorization";
import { getSlackClient, withSlackRetries } from "@/chat/slack/client";
import { isDmChannel } from "@/chat/slack-format/ids";
import { buildSlackOAuthAuthorizationMessage } from "@/chat/slack/oauth-authorization-message";
import {
  postSlackEphemeralMessage,
  // ast-grep-ignore: no-raw-slack-turn-post -- private auth link, ephemeral or DM, not Turn output
  postSlackMessage,
} from "@/chat/slack/outbound";
import type { KnownBlock } from "@slack/types";

export async function deliverPrivateMessage(
  app: Pick<AppContext, "config">,
  input: {
    channelId?: string | undefined;
    threadTs?: string | undefined;
    userId: string;
    text: string;
    blocks?: KnownBlock[];
  },
): Promise<PrivateDeliveryResult> {
  let client: ReturnType<typeof getSlackClient>;
  try {
    client = getSlackClient(app);
  } catch {
    logWarn("oauth.private_delivery.skipped", {
      "app.reason": "missing_bot_token",
    });
    return false;
  }

  if (input.channelId) {
    try {
      if (isDmChannel(input.channelId)) {
        // ast-grep-ignore: no-raw-slack-turn-post -- private auth link, ephemeral or DM, not Turn output
        await postSlackMessage(app, {
          channelId: input.channelId,
          text: input.text,
          blocks: input.blocks,
          threadTs: input.threadTs,
        });
      } else {
        await postSlackEphemeralMessage(app, {
          channelId: input.channelId,
          userId: input.userId,
          text: input.text,
          blocks: input.blocks,
          threadTs: input.threadTs,
        });
      }
      return "in_context";
    } catch (error) {
      logWarn("oauth.private_delivery.failed", {
        "app.slack.error":
          error instanceof Error ? error.message : String(error),
        "app.slack.channel": input.channelId,
      });
    }
  }

  try {
    const dmChannelId = (
      await withSlackRetries(
        () => client.conversations.open({ users: input.userId }),
        3,
        {
          action: "conversations.open",
          spanAttributes: { "app.slack.user_id": input.userId },
        },
      )
    ).channel?.id;
    if (!dmChannelId) {
      logWarn("oauth.dm.fallback.failed", { "app.reason": "no_dm_channel_id" });
      return false;
    }

    // ast-grep-ignore: no-raw-slack-turn-post -- private auth link, ephemeral or DM, not Turn output
    await postSlackMessage(app, {
      channelId: dmChannelId,
      text: input.text,
      blocks: input.blocks,
    });
    return "fallback_dm";
  } catch (error) {
    logWarn("oauth.dm.fallback.failed", {
      "app.slack.error": error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

export async function deliverSlackSignIn(
  app: Pick<AppContext, "config">,
  request: OAuthAuthorizationRequest,
  input: {
    channelId?: string | undefined;
    threadTs?: string | undefined;
    userId: string;
  },
): Promise<PrivateDeliveryResult> {
  return await deliverPrivateMessage(app, {
    channelId: input.channelId,
    threadTs: input.threadTs,
    userId: input.userId,
    ...buildSlackOAuthAuthorizationMessage(request),
  });
}
