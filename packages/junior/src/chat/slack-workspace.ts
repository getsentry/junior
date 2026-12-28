import type {
  SlackChannelId,
  SlackTeamId,
  SlackUserId,
} from "@/chat/slack-format/ids";
import type { Target } from "@/chat/tool-support/action-description";

export interface SlackUserProfile {
  id: string;
  team_id?: string | undefined;
  name?: string | undefined;
  real_name?: string | undefined;
  display_name?: string | undefined;
  title?: string | undefined;
  email?: string | undefined;
  status_text?: string | undefined;
  status_emoji?: string | undefined;
  avatar_url?: string | undefined;
  is_bot: boolean;
  is_deleted: boolean;
  timezone?: string | undefined;
  profile_fields?: Array<{
    id: string;
    label?: string | undefined;
    value?: string | undefined;
    alt?: string | undefined;
  }>;
}

export interface SlackUserSearchResult {
  users: SlackUserProfile[];
  searched_pages: number;
  searched_user_count: number;
  truncated: boolean;
}

export type SlackChannelReadDenialReason =
  | "private"
  | "not_found"
  | "not_in_channel"
  | "missing_scope"
  | "unknown";

export type SlackChannelReadAccess =
  | {
      allowed: true;
      channelName?: string;
      isMember?: boolean;
      isPublic?: boolean;
    }
  | { allowed: false; error: string; reason: SlackChannelReadDenialReason };

export interface SlackWorkspace {
  botUserId(): string | undefined;
  channelTarget(channel: string): Promise<Target>;
  checkChannelReadAccess(channel: {
    channelId: SlackChannelId;
    teamId: SlackTeamId;
  }): Promise<SlackChannelReadAccess>;
  findActiveMember(
    userId: SlackUserId,
    teamId: string,
    signal?: AbortSignal,
  ): Promise<SlackUserProfile | undefined>;
  findUserByEmail(email: string): Promise<SlackUserProfile | null>;
  isDndActive(
    userId: string,
    nowMs: number,
    signal?: AbortSignal,
  ): Promise<boolean | undefined>;
  isUserActive(userId: string): Promise<boolean | undefined>;
  openDirectMessage(userId: string): Promise<string>;
  readUser(
    userId: SlackUserId,
    signal?: AbortSignal,
  ): Promise<SlackUserProfile>;
  searchUsers(options: {
    limit?: number;
    maxPages?: number;
    query: string;
  }): Promise<SlackUserSearchResult>;
  sendDirectMessage(message: { text: string; userId: string }): Promise<void>;
  teamId(): Promise<string | undefined>;
}

export interface SlackWorkspaceContext {
  slackWorkspace: SlackWorkspace;
}
