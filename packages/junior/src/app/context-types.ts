import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AgentSandbox } from "@/chat/agent/sandbox";
import type { ApnsClient } from "@/chat/notifications/apns";
import type { ToolPlan } from "@/chat/agent/tools";
import type { ChatConfig } from "@/chat/config";
import type { AppStores } from "@/chat/db";
import type { EventTaskFacts } from "@/chat/events/watch-creator";
import type { GatewayProviderCopies } from "@/chat/gateway-providers/routing";
import type { PluginCatalogRuntime } from "@/chat/plugins/registry";
import type { ActiveMcpCatalogSummary } from "@/chat/tool-support/skill/mcp-tool-summary";
import type { QueueProvider } from "@/queue/contract";
import type { SandboxProvider } from "@/chat/sandbox/provider";
import type { SkillDiscoveryCache } from "@/chat/skills";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-table";
import type { SlackTeamDomainCache } from "@/chat/slack/team-domain";
import type { SlackUserCache } from "@/chat/slack/user";
import type { AppState } from "@/chat/state/adapter";
import type { ClaimedTurn } from "@/core/turn/state";
import type { JuniorSqlExecutor } from "@/db/db";
import type { HostEngineContext } from "@/turn-steps/engine-context";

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
  engine: HostEngineContext;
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
      sandbox: Pick<
        AgentSandbox,
        "captureRepositoryInstructions" | "sandboxRef"
      >;
      switchedEvents: ReadonlyMap<string, EventTaskFacts>;
    }
  >;
  close(): Promise<void>;
}
