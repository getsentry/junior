import {
  getCapturedSlackApiCalls,
  getCapturedSlackFileUploadCalls,
  type CapturedSlackApiCall,
  type CapturedSlackFileUploadCall,
  type SlackApiMethod,
} from "../msw/handlers/slack-api";

export class SlackApiOutbox {
  calls(method?: SlackApiMethod): CapturedSlackApiCall[] {
    return getCapturedSlackApiCalls(method);
  }

  authorizationLinks(userId: string): string[] {
    return this.calls("chat.postEphemeral").flatMap((call) => {
      const blocks = (call.params["blocks"] ?? []) as Array<{
        accessory?: { action_id?: string; url?: string };
      }>;
      const url = blocks.find(
        (block) => block.accessory?.action_id === "oauth_connect",
      )?.accessory?.url;
      return call.params["user"] === userId && url ? [url] : [];
    });
  }

  fileUploads(): CapturedSlackFileUploadCall[] {
    return getCapturedSlackFileUploadCalls();
  }

  homeViews(): CapturedSlackApiCall[] {
    return this.calls("views.publish");
  }

  messages(): CapturedSlackApiCall[] {
    return this.calls("chat.postMessage");
  }

  reactionAdds(): CapturedSlackApiCall[] {
    return this.calls("reactions.add");
  }

  reactionRemovals(): CapturedSlackApiCall[] {
    return this.calls("reactions.remove");
  }

  reactions(): CapturedSlackApiCall[] {
    return this.reactionAdds();
  }
}

export const slackApiOutbox = new SlackApiOutbox();
