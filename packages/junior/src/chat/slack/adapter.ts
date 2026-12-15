import {
  createSlackAdapter,
  type SlackAdapter,
  type SlackAdapterConfig,
} from "@chat-adapter/slack";
import type { ChatConfig } from "@/chat/config";
import { createChatSdkLogger } from "@/chat/logging";

export function createJuniorSlackAdapter(
  config?: SlackAdapterConfig,
): SlackAdapter {
  return createSlackAdapter(config);
}

export function createAppSlackAdapter(
  slack: ChatConfig["slack"],
): SlackAdapter {
  if (!slack.signingSecret) {
    throw new Error("SLACK_SIGNING_SECRET is required");
  }
  return createJuniorSlackAdapter({
    logger: createChatSdkLogger().child("slack"),
    signingSecret: slack.signingSecret,
    ...(slack.botToken ? { botToken: slack.botToken } : undefined),
    ...(slack.clientId ? { clientId: slack.clientId } : undefined),
    ...(slack.clientSecret ? { clientSecret: slack.clientSecret } : undefined),
  });
}
