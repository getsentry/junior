import type { SlackAdapter } from "@chat-adapter/slack";
import type { NotificationsContext } from "@/chat/notifications/context";
import type { SlackUserCache } from "@/chat/slack/user";
import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";

export interface AppContext extends EngineAppContext, NotificationsContext {
  slackAdapter(): SlackAdapter;
  slackUsers: SlackUserCache;
  close(): Promise<void>;
}
