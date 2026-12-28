import {
  escapeSlackMrkdwnText,
  formatSlackLink,
} from "@/chat/slack-format/mrkdwn";
import type { KnownBlock } from "@slack/types";
import type { OAuthAuthorizationRequest } from "@/chat/oauth-authorization";

const ACCOUNT_SCOPE_NOTE =
  "This connects only your account. I can see only what you can see.";

export function buildSlackOAuthAuthorizationMessage(
  args: OAuthAuthorizationRequest,
): { text: string; blocks: KnownBlock[] } {
  return {
    text: `${formatSlackLink(args.authorizationUrl, args.label)}. ${ACCOUNT_SCOPE_NOTE} ${args.completionText}`,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `*${escapeSlackMrkdwnText(args.label)}*\n${ACCOUNT_SCOPE_NOTE}\n${escapeSlackMrkdwnText(args.completionText)}`,
        },
        accessory: {
          type: "button",
          text: { type: "plain_text", text: "Connect" },
          style: "primary",
          url: args.authorizationUrl,
          action_id: "oauth_connect",
        },
      },
    ],
  };
}
