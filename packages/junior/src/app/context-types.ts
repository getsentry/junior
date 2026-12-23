import type { BaseContext } from "@/base-context";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { ApnsClient } from "@/chat/notifications/apns";
import type { ToolPlan } from "@/chat/tool-exposure";
import type { EventTaskFacts } from "@/chat/events/watch-creator";
import type { GatewayProviderCopies } from "@/chat/gateway-providers/routing";
import type { PluginCatalogRuntime } from "@/chat/plugins/registry";
import type { ActiveMcpCatalogSummary } from "@/chat/mcp/active-catalog";
import type { RepositoryInstructions } from "@/chat/repository-instructions-types";
import type { SandboxProvider } from "@/chat/sandbox/provider-types";
import type { SandboxRef } from "@/chat/sandbox/ref";
import type { SkillDiscoveryCache } from "@/chat/skills";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-types";
import type { SlackTeamDomainCache } from "@/chat/slack/team-domain";
import type { SlackUserCache } from "@/chat/slack/user";
import type { ClaimedTurn } from "@/core/turn/state";
import type { ThreadEventStore } from "@/threads/history";
import type { ThreadMessageSearchStore } from "@/threads/message-search";
import type { ThreadStore } from "@/threads/store";

export interface JuniorAppPaths {
  cwd: string;
  home: string;
  skillRoots: string[];
  pluginRoots: string[];
}

export interface AppPaths extends JuniorAppPaths {
  skillRoots: string[];
}

export interface AppStores {
  threads: ThreadStore;
  events: ThreadEventStore;
  search: ThreadMessageSearchStore;
}

export interface AppContext extends BaseContext {
  apns: ApnsClient | undefined;
  builtSystemPrompts: BuiltSystemPrompts | undefined;
  paths: AppPaths;
  stores: AppStores;
  attachmentStorage: AttachmentStorage;
  sandboxProvider: SandboxProvider;
  plugins: PluginRegistration[];
  coreRegistrations: PluginRegistration[];
  catalog: PluginCatalogRuntime;
  slackAdapter(): SlackAdapter;
  slackTeamDomains: SlackTeamDomainCache;
  slackBotTeamIds: Map<string, Promise<string>>;
  slackUsers: SlackUserCache;
  skillDiscovery: SkillDiscoveryCache;
  gatewayProviderCopies: GatewayProviderCopies;
  threadTitles: Map<string, Promise<string | undefined>>;
  stepToolPlans: WeakMap<
    ClaimedTurn,
    ToolPlan & {
      activeMcpCatalogs: ActiveMcpCatalogSummary[];
      repliesOnWeb: boolean;
      sandbox: {
        captureRepositoryInstructions(
          signal?: AbortSignal,
        ): Promise<RepositoryInstructions | undefined>;
        sandboxRef(): SandboxRef | undefined;
      };
      switchedEvents: ReadonlyMap<string, EventTaskFacts>;
    }
  >;
  close(): Promise<void>;
}
