import type { SlackUserId } from "@/chat/slack-format/ids";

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

export interface SlackWorkspace {
  botUserId(): string | undefined;
  findActiveMember(
    userId: SlackUserId,
    teamId: string,
    signal?: AbortSignal,
  ): Promise<SlackUserProfile | undefined>;
  findUserByEmail(email: string): Promise<SlackUserProfile | null>;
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
  teamId(): Promise<string | undefined>;
}

export interface SlackWorkspaceContext {
  slackWorkspace: SlackWorkspace;
}
