import {
  createSlackAdapter,
  type SlackAdapter,
  type SlackAdapterConfig,
} from "@chat-adapter/slack";
import type { ChatConfig } from "@/chat/config";
import { createChatSdkLogger } from "@/chat/logging";

/**
 * Create the repository's Slack adapter.
 *
 * Junior used to patch private Slack adapter internals to alter native stream
 * buffering. Visible reply delivery now relies on completed assistant-message
 * thread posts plus status updates, so we keep the documented surface.
 */
export function createJuniorSlackAdapter(
  config?: SlackAdapterConfig,
): SlackAdapter {
  return createSlackAdapter(config);
}

/** Create the Slack adapter for one app from its Slack config. */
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
