import type { SlackAdapter } from "@chat-adapter/slack";
import type { BaseContext } from "@/base-context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { ApnsClient } from "@/chat/notifications/apns";
import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { CoreRegistration } from "@/chat/plugin-hooks/core-registration";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import type { SkillsContext } from "@/chat/skills-context";
import type { SlackTeamDomainCache } from "@/chat/slack/team-domain";
import type { SlackUserCache } from "@/chat/slack/user";
import type { ThreadsContext } from "@/threads/context";
import type { TurnStepsContext } from "@/turn-steps/context";

export interface AppContext
  extends
    BaseContext,
    ThreadsContext,
    PluginsContext,
    ObjectCardsContext,
    SandboxContext,
    AttachmentsContext,
    GatewayProvidersContext,
    SkillsContext,
    TurnStepsContext {
  coreRegistrations: CoreRegistration[];
  apns: ApnsClient | undefined;
  slackAdapter(): SlackAdapter;
  slackTeamDomains: SlackTeamDomainCache;
  slackBotTeamIds: Map<string, Promise<string>>;
  slackUsers: SlackUserCache;
  close(): Promise<void>;
}
