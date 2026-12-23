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
  Platform,
  PluginSandbox,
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
import type { AgentTurnSurface } from "@/chat/tool-support/agent-tools";
import type { Skill, SkillMetadata } from "@/chat/skills";
import type { ToolRegistry } from "@/chat/tool-support/definition";
import type { JuniorToolOutput } from "@/chat/tool-support/structured-result";
import type { WebActor, LocalActor, Actor, SlackActor } from "@/chat/actor";
import type { SlackActionToken } from "@/chat/slack/action-token";
import type { GeneratedFileRef } from "@/chat/sandbox/file-uploads";
import type { MessageAgent } from "@/chat/tool-support/agent-tools";
import type { SpawnAgent } from "@/chat/tool-support/agent-tools";
import type { AttachmentStorage } from "@/chat/attachments/storage";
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

export interface ViewImageToolDeps {
  readFile?: (path: string) => Promise<Buffer | null | undefined>;
}

export interface ToolHooks {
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
  app: AppContext;
  attachmentStorage?: AttachmentStorage | undefined;
  messageAgent?: MessageAgent;
  spawnAgent?: SpawnAgent;
  threadId: string;
  turnId?: string;
  requesterMessageId?: string | undefined;
  turnTools: TurnBehavior["tools"];
  listedTools?: TurnBehavior["tools"];
  parentThreadId?: string;
  location?: Location;
  forkPromptLocation?: SlackLocation | undefined;
  /*
   * TODO(dcramer): Remove locationId after memory and plugin contexts read
   * Location directly.
   */
  locationId?: string;
  threadPrivacy?: ThreadPrivacy | undefined;
  spaceId?: string | undefined;

  destination: Destination;

  actor?: Actor | undefined;
  actorIsApp?: boolean | undefined;
  resolveActorIdentity?:
    | (() => Promise<{ identity: Identity; user?: User } | undefined>)
    | undefined;
  source: Source;
  requesterIdentityId?: string | undefined;
  watchCreator?: WatchCreator | undefined;
  surface?: AgentTurnSurface;
  userText?: string;
  configuration?: Record<string, unknown>;
  locationConfiguration?: LocationConfigurationService | undefined;
  egress: PluginEgress;
  mcpToolManager?: McpToolManager;
  runActorCommand?: SandboxWorkspace["runCommand"];
  workspace: SandboxWorkspace;
  workspaces?: {
    activeWorkspaceId(): string | undefined;
    switch(workspace: Workspace, signal?: AbortSignal): Promise<void>;
  };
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

export interface ToolState {
  getOperationResult: <T>(operationKey: string) => T | undefined;
  setOperationResult: (operationKey: string, result: unknown) => Promise<void>;
}

export interface CreateToolsOptions {
  automationSkills?: readonly SkillMetadata[];
  pluginSandbox?: PluginSandbox;
  toolState: ToolState;
}

export type CreateTools = (
  availableSkills: SkillMetadata[],
  hooks: ToolHooks,
  context: ToolRuntimeContext,
  options: CreateToolsOptions,
) => ToolRegistry;

export interface ToolDefinitionsKey {
  platform: Platform;
}

export type ListToolDefinitions = (
  app: Pick<AppContext, "coreRegistrations" | "config" | "plugins" | "stores">,
  key: ToolDefinitionsKey,
) => ToolRegistry;
