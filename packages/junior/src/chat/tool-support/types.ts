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
  conversationWorkQueue?: ThreadWorkQueue | undefined;
  messageAgent?: MessageAgent;
  spawnAgent?: SpawnAgent;
  conversationId: string;
  turnId?: string;
  requesterMessageId?: string | undefined;
  turnTools: TurnBehavior["tools"];
  lead?: boolean;
  /**
   * Tools that the Turn lists, from its Prompt mode. A Thread lists the tools
   * of every sender, and the ones that `turnTools` does not allow are
   * disabled. Omitted means `turnTools`.
   */
  listedTools?: TurnBehavior["tools"];
  parentConversationId?: string;
  location?: Location;
  forkPromptLocation?: SlackLocation | undefined;
  /*
   * TODO(dcramer): Remove locationId after memory and plugin contexts read
   * Location directly.
   */
  locationId?: string;
  conversationPrivacy?: ThreadPrivacy | undefined;
  spaceId?: string | undefined;

  destination: Destination;

  actor?: Actor | undefined;
  actorIsApp?: boolean | undefined;
  resolveActorIdentity?:
    | (() => Promise<{ identity: Identity; user?: User } | undefined>)
    | undefined;
  source: Source;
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
