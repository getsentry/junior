import type { AppContext } from "@/app/context-types";
import type { FileUpload } from "chat";
import type { TurnBehavior } from "@/threads/kind-behavior";
import type {
  ParentMessageSource,
  EventAutomationSource,
  WebSource,
  EventSource,
  Destination,
  Identity,
  Location,
  LocalDestination,
  LocalSource,
  PluginDispatchSource,
  PluginEgress,
  SlackDestination,
  SlackLocation,
  SlackSource,
  Source,
  ScheduledAutomationSource,
  User,
} from "@sentry/junior-plugin-api";
import type { McpToolManager } from "@/chat/mcp/tool-manager";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import type { AgentTurnSurface } from "@/chat/task-execution/checkpoint";
import type { Skill } from "@/chat/skills";
import type { JuniorToolOutput } from "@/chat/tool-support/structured-result";
import type { WebActor, LocalActor, Actor, SlackActor } from "@/chat/actor";
import type { SlackActionToken } from "@/chat/slack/action-token";
import type { GeneratedFileRef } from "@/chat/sandbox/file-uploads";
import type { MessageAgent, SpawnAgent } from "@/chat/agent/types";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { Workspace } from "@/workspaces/types";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import type { LocationConfigurationService } from "@/chat/configuration/types";
import type { WatchCreator } from "@/chat/events/watch-creator";

export interface ImageGenerateToolDeps {
  fetch?: typeof fetch;
}

export interface WebFetchToolDeps {
  execute?: (input: {
    url: string;
  }) => Promise<JuniorToolOutput> | JuniorToolOutput;
}

export interface WebSearchToolDeps {
  execute?: (input: {
    query: string;
    max_results?: number | undefined;
  }) => Promise<JuniorToolOutput> | JuniorToolOutput;
}

/** Optional host image reader for deterministic tool execution without sandbox I/O. */
export interface ViewImageToolDeps {
  readFile?: (path: string) => Promise<Buffer | null | undefined>;
}

export interface ToolHooks {
  /**
   * Materialize generated files and return sandbox paths that exist before the
   * generating tool reports success.
   */
  writeGeneratedFiles?: (
    files: FileUpload[],
  ) => GeneratedFileRef[] | Promise<GeneratedFileRef[]>;
  onSkillLoaded?: (skill: Skill) => void | Promise<void>;
  toolOverrides?:
    | {
        imageGenerate?: ImageGenerateToolDeps;
        viewImage?: ViewImageToolDeps;
        webFetch?: WebFetchToolDeps;
        webSearch?: WebSearchToolDeps;
      }
    | undefined;
}

interface BaseToolRuntimeContext {
  /** The app services. Tools read config and app services from it. */
  app: AppContext;
  attachmentStorage?: AttachmentStorage | undefined;
  /** Queue of the app. Without it, Inbox item tools use the Vercel queue. */
  conversationWorkQueue?: ThreadWorkQueue | undefined;
  messageAgent?: MessageAgent;
  spawnAgent?: SpawnAgent;
  /**
   * Opaque Junior conversation/session identity for this turn.
   * Interactive Slack turns use `slack:{channelId}:{threadTs}`.
   * Scheduled/web turns use an internal id such as `agent-dispatch:{id}`.
   * Do not parse as Slack unless the value starts with `slack:`.
   */
  conversationId: string;
  /** Turn that runs this tool call. */
  turnId?: string;
  /** Tools that this Turn's kind and opener allow, from `turnBehavior`. */
  turnTools: TurnBehavior["tools"];
  /**
   * Tools that the Turn lists, from its Prompt mode. A Thread lists the tools
   * of every sender, and the ones that `turnTools` does not allow are
   * disabled. Omitted means `turnTools`.
   */
  listedTools?: TurnBehavior["tools"];
  /** Parent Conversation. Unset for a root. Use it only as the tree edge. */
  parentConversationId?: string;
  /** Location associated with this Conversation. */
  location?: Location;
  /**
   * The source's Slack Location when a web fork, such as a Quick question,
   * gets its source's tools (`loadForkPromptLocation`). It lists their Slack
   * tools, disabled.
   */
  forkPromptLocation?: SlackLocation | undefined;
  // TODO(dcramer): Remove locationId after memory and plugin contexts read
  // Location directly.
  /** Legacy Location identity used by memory and plugin contexts. */
  locationId?: string;
  /** Stored Conversation visibility used by tools. */
  conversationPrivacy?: ThreadPrivacy | undefined;
  /** The Space of the Conversation's root, read when the Turn starts. */
  spaceId?: string | undefined;

  /** Runtime-owned default outbound destination for this invocation. */
  destination: Destination;

  actor?: Actor | undefined;
  /** The Actor is an app or bot, not a person. From `AgentRun.actorIsApp`. */
  actorIsApp?: boolean | undefined;
  resolveActorIdentity?:
    | (() => Promise<{ identity: Identity; user?: User } | undefined>)
    | undefined;
  /** Runtime-owned source where this invocation came from. */
  source: Source;
  /** Who a Watch that this Run sets serves. Unset when nobody asked. */
  watchCreator?: WatchCreator | undefined;
  /** Runtime surface that owns final delivery semantics for this turn. */
  surface?: AgentTurnSurface;
  userText?: string;
  configuration?: Record<string, unknown>;
  /** The Slack channel's configuration, when the Run has a channel. */
  locationConfiguration?: LocationConfigurationService | undefined;
  egress: PluginEgress;
  mcpToolManager?: McpToolManager;
  /**
   * Run a command for the Actor, with the env that `bash` gets, such as a
   * git identity. `workspace.runCommand` adds none of it. Tools that commit
   * for the Actor exist only with it.
   */
  runActorCommand?: SandboxWorkspace["runCommand"];
  workspace: SandboxWorkspace;
  workspaces?: {
    activeWorkspaceId(): string | undefined;
    switch(workspace: Workspace, signal?: AbortSignal): Promise<void>;
  };
  /** Report whether the model currently executing the turn accepts images. */
  supportsImageInput?: () => boolean;
}

interface SlackToolRuntimeContext extends BaseToolRuntimeContext {
  destination: SlackDestination;
  actor?: SlackActor | undefined;
  source: SlackSource;
  slackActionToken?: SlackActionToken | undefined;
}

interface LocalToolRuntimeContext extends BaseToolRuntimeContext {
  destination: LocalDestination;
  actor?: LocalActor | undefined;
  source: LocalSource;
  slackActionToken?: never | undefined;
}

interface WebToolRuntimeContext extends BaseToolRuntimeContext {
  destination: Destination;
  actor?: WebActor | undefined;
  source: WebSource;
  slackActionToken?: never | undefined;
}

export type ToolRuntimeContext =
  | LocalToolRuntimeContext
  | SlackToolRuntimeContext
  | WebToolRuntimeContext
  | (BaseToolRuntimeContext & {
      destination: Destination;
      actor?: Actor | undefined;
      source:
        | ParentMessageSource
        | EventAutomationSource
        | PluginDispatchSource
        | EventSource
        | ScheduledAutomationSource;
      slackActionToken?: never | undefined;
    });

/**
 * The results of a Turn's side-effect tool calls, by operation key, so a
 * repeated call returns the first result. `setOperationResult` makes the
 * result readable before it resolves.
 */
export interface ToolState {
  getOperationResult: <T>(operationKey: string) => T | undefined;
  setOperationResult: (operationKey: string, result: unknown) => Promise<void>;
}
