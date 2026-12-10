// The app context type, apart from the module that builds it. Code that takes
// the context, or a `Pick` of it, imports the type from here, so it does not
// import the builder and its dependencies.
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AgentSandbox } from "@/chat/agent/sandbox";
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

/** Directories that a host keeps its app content in. */
export interface JuniorAppPaths {
  /** The directory that plugin packages and the dashboard resolve from. */
  cwd: string;
  /** The app home directory, with `SOUL.md`, `WORLD.md`, and app content. */
  home: string;
  /** Skill directories of the app. */
  skillRoots: string[];
  /** Directories of app-local plugins. */
  pluginRoots: string[];
}

/** Directories that the app reads its content from. */
export interface AppPaths extends JuniorAppPaths {
  /** Skill directories: the built-in skills, then the app's. */
  skillRoots: string[];
}

/** Reads the current time. */
export interface Clock {
  now(): number;
}

/**
 * App services that the composition root (`createApp`, a CLI command, or a
 * test) builds once with `createAppContext`. The context owns its SQL pool,
 * state, and queue clients, and `close()` releases them.
 */
export interface AppContext {
  /**
   * The system prompts of the `juniorNitro()` build. With no build, each Turn
   * builds its system prompt from the plugins and `paths.home`.
   */
  builtSystemPrompts: BuiltSystemPrompts | undefined;
  config: ChatConfig;
  paths: AppPaths;
  sql: JuniorSqlExecutor;
  stores: AppStores;
  state: AppState;
  queue: QueueProvider;
  /**
   * The attachment storage of this app, built once from
   * `config.attachmentStorage`. The API, the workers, and retention share it,
   * so the `memory` provider keeps one copy per app.
   */
  attachmentStorage: AttachmentStorage;
  /** The sandbox provider that the composition root chose for this app. */
  sandboxProvider: SandboxProvider;
  /** App plugins, validated and sorted by manifest name. */
  plugins: PluginRegistration[];
  /** The plugin catalog, built from the app plugin config. */
  catalog: PluginCatalogRuntime;
  clock: Clock;
  /**
   * The Slack adapter of this app. It is built from `config.slack` on first
   * use, so an app without Slack config can start.
   */
  slackAdapter(): SlackAdapter;
  /** Slack workspace domains that this instance looked up. */
  slackTeamDomains: SlackTeamDomainCache;
  /** The Slack team id of each bot token, looked up once per token. */
  slackBotTeamIds: Map<string, Promise<string>>;
  /** Slack profiles that this instance looked up. */
  slackUsers: SlackUserCache;
  /** The skills that this instance discovered last. */
  skillDiscovery: SkillDiscoveryCache;
  /** Local copies of the enabled gateway providers that model calls read. */
  gatewayProviderCopies: GatewayProviderCopies;
  /** Title generation in flight, by Conversation id. */
  conversationTitles: Map<string, Promise<string | undefined>>;
  /**
   * The tool plan of each core Turn step, by its claim, so the step's prompt
   * reads the tools and active MCP catalogs that the step built. A step
   * attempt gets a new claim.
   */
  stepToolPlans: WeakMap<
    ClaimedTurn,
    ToolPlan & {
      activeMcpCatalogs: ActiveMcpCatalogSummary[];
      /** False for a Turn with an `only` tool list, which gets no skills. */
      listsSkills: boolean;
      /** A Quick question with its Slack source's system prompt. */
      repliesOnWeb: boolean;
      sandbox: Pick<
        AgentSandbox,
        "captureRepositoryInstructions" | "sandboxRef"
      >;
      /**
       * The task facts that the prompt shows for each snapshot ready Event
       * that the step switched for, by input id.
       */
      switchedEvents: ReadonlyMap<string, EventTaskFacts>;
    }
  >;
  /** Release the SQL pool, the state connection, and lock heartbeats. */
  close(): Promise<void>;
}
