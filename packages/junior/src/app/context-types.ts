import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { StateAdapter } from "chat";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { ApnsClient } from "@/chat/notifications/apns";
import type { ToolPlan } from "@/chat/tool-exposure";
import type { ChatConfig } from "@/chat/config";
import type { EventTaskFacts } from "@/chat/events/watch-creator";
import type { GatewayProviderCopies } from "@/chat/gateway-providers/routing";
import type { PluginCatalogRuntime } from "@/chat/plugins/registry";
import type { ActiveMcpCatalogSummary } from "@/chat/mcp/active-catalog";
import type { QueueProvider } from "@/queue/contract";
import type { RepositoryInstructions } from "@/chat/repository-instructions-types";
import type { SandboxProvider } from "@/chat/sandbox/provider-types";
import type { SandboxRef } from "@/chat/sandbox/ref";
import type { SkillDiscoveryCache } from "@/chat/skills";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-types";
import type { SlackTeamDomainCache } from "@/chat/slack/team-domain";
import type { SlackUserCache } from "@/chat/slack/user";
import type { AppState } from "@/chat/state/adapter";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import type { JuniorSqlExecutor } from "@/db/db";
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

export interface Clock {
  now(): number;
}

export interface AppStores {
  threads: ThreadStore;
  events: ThreadEventStore;
  search: ThreadMessageSearchStore;
}

export type AppEngineContext = EngineContext & { state: StateAdapter };

export interface AppContext {
  apns: ApnsClient | undefined;
  builtSystemPrompts: BuiltSystemPrompts | undefined;
  config: ChatConfig;
  paths: AppPaths;
  sql: JuniorSqlExecutor;
  stores: AppStores;
  state: AppState;
  queue: QueueProvider;
  attachmentStorage: AttachmentStorage;
  sandboxProvider: SandboxProvider;
  plugins: PluginRegistration[];
  coreRegistrations: PluginRegistration[];
  catalog: PluginCatalogRuntime;
  clock: Clock;
  engine: AppEngineContext;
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
