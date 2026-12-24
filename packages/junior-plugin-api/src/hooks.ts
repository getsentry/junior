import type * as z from "zod";
import type { PluginContext } from "./context";
import type { AnnotatedObject } from "./object-annotations";
import type {
  ThreadSidebarHookContext,
  ThreadSidebarResult,
} from "./annotations";
import type {
  EgressHookContext,
  EgressResponseHookContext,
  FindAccountHookContext,
  IssueCredentialHookContext,
  PluginCredentialResult,
  PluginGrant,
  PluginProviderAccount,
  ResolveOAuthAccountHookContext,
  SearchUsersHookContext,
} from "./credentials";
import type {
  HeartbeatHookContext,
  HeartbeatResult,
  OperationalReportHookContext,
  ProfileReportHookContext,
  ApiRouteRegistrationHookContext,
  PluginOperationalReportContent,
  PluginRoute,
  PluginRouteApp,
  RouteRegistrationHookContext,
  SlackFooterLink,
  SlackFooterLinkHookContext,
  UnfinishedWorkHookContext,
  UnfinishedWorkResult,
} from "./operations";
import type {
  AfterMcpToolHookContext,
  Audience,
  BeforeMcpToolHookContext,
  GuardianContext,
  GuardianResult,
  AfterToolExecuteHookContext,
  BeforeToolExecuteHookContext,
  CommandEnvHookContext,
  PluginEgress,
  PluginToolDefinition,
  SandboxPrepareHookContext,
  ToolRegistrationHookContext,
  WorkspacePrepareHookContext,
  WorkspaceFinalize,
} from "./tools";
import type { InboxItemActionHookContext } from "./inbox-items";
import type {
  PromptMessage,
  SystemPromptBuildContext,
  UserPromptContext,
  UserPromptContribution,
} from "./prompt";

export interface PluginGuardianCall {
  tool: string;
  input: Record<string, unknown>;
  audience?: Audience | undefined;
}

export interface GuardianFactsContext extends GuardianContext {
  workspaceRepos(): Promise<Array<{ provider: string; repo: string }>>;
}

export interface PluginGuardianHooks {
  context?(
    call: PluginGuardianCall | undefined,
    ctx: GuardianFactsContext,
  ): Promise<string[]>;
  tools?: Record<
    string,
    (
      input: Record<string, unknown>,
      ctx: GuardianContext,
    ) => Promise<GuardianResult>
  >;
}

export interface FormatMarkdownHookContext {
  config: Record<string, string>;
  mention(account: { provider: string; handle: string }): string | undefined;
  text: string;
}

export type CompactionContextHookContext = Pick<
  PluginContext,
  "db" | "log" | "plugin"
> & {
  threadId: string;
};

export type TurnStartSummaryHookContext = Pick<
  PluginContext,
  "db" | "log" | "plugin"
> & {
  threadId: string;
  turnId?: string;
  modelId: string;
};

export interface TurnStartSummaryTokens {
  historyTokens: number;
  replacementTokens: number;
}

export interface TurnStartSummary {
  throughSeq: number;
  summary: string;
  shouldReplace(tokens: TurnStartSummaryTokens): boolean;
}

export type TurnStartSummaryOffer = TurnStartSummary | "pending";

export type PurgeThreadsHookContext = Pick<
  PluginContext,
  "db" | "log" | "plugin"
> & {
  threadIds: string[];
};

export type ParentAgentFieldContext = Pick<
  PluginContext,
  "db" | "log" | "plugin"
> & {
  threadId: string;
  parentThreadId: string;
};

export interface ParentAgentField {
  description: string;
  schema: z.ZodType;
  load(ctx: ParentAgentFieldContext): Promise<unknown>;
}

export interface ThreadTitleContextHookContext extends PluginContext {
  config: Record<string, string>;
  egress: PluginEgress;
  signal: AbortSignal;
  text: string;
}

export interface PluginHooks {
  threadTitleContext?(
    ctx: ThreadTitleContextHookContext,
  ): Promise<string[] | undefined> | string[] | undefined;
  threadSidebar?(
    ctx: ThreadSidebarHookContext,
  ): Promise<ThreadSidebarResult> | ThreadSidebarResult;
  systemPrompt?(
    ctx: SystemPromptBuildContext,
  ): Promise<PromptMessage[]> | PromptMessage[];
  userPrompt?(
    ctx: UserPromptContext,
  ):
    | Promise<UserPromptContribution[] | undefined>
    | UserPromptContribution[]
    | undefined;
  commandEnv?(ctx: CommandEnvHookContext): Promise<void> | void;
  beforeToolExecute?(ctx: BeforeToolExecuteHookContext): Promise<void> | void;
  afterToolExecute?(ctx: AfterToolExecuteHookContext): Promise<void> | void;
  beforeMcpTool?(
    ctx: BeforeMcpToolHookContext,
  ): Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
  afterMcpTool?(
    ctx: AfterMcpToolHookContext,
  ):
    | Promise<{ objectAnnotations: AnnotatedObject[] } | void>
    | { objectAnnotations: AnnotatedObject[] }
    | void;
  guardian?: PluginGuardianHooks;
  grantForEgress?(
    ctx: EgressHookContext,
  ): Promise<PluginGrant | undefined> | PluginGrant | undefined;
  inboxItemAction?(ctx: InboxItemActionHookContext): Promise<void> | void;
  compactionContext?(
    ctx: CompactionContextHookContext,
  ): Promise<PromptMessage[] | undefined> | PromptMessage[] | undefined;
  turnStartSummary?(
    ctx: TurnStartSummaryHookContext,
  ):
    | Promise<TurnStartSummaryOffer | undefined>
    | TurnStartSummaryOffer
    | undefined;
  purgeThreads?(ctx: PurgeThreadsHookContext): Promise<void>;
  parentAgentField?(): ParentAgentField;
  heartbeat?(
    ctx: HeartbeatHookContext,
  ): Promise<HeartbeatResult | void> | HeartbeatResult | void;
  unfinishedWork?(
    ctx: UnfinishedWorkHookContext,
  ): Promise<UnfinishedWorkResult> | UnfinishedWorkResult;
  issueCredential?(
    ctx: IssueCredentialHookContext,
  ): Promise<PluginCredentialResult> | PluginCredentialResult;
  onEgressResponse?(ctx: EgressResponseHookContext): Promise<void> | void;
  operationalReport?(
    ctx: OperationalReportHookContext,
  ):
    | Promise<PluginOperationalReportContent | undefined>
    | PluginOperationalReportContent
    | undefined;
  profileReport?(
    ctx: ProfileReportHookContext,
  ):
    | Promise<PluginOperationalReportContent | undefined>
    | PluginOperationalReportContent
    | undefined;
  apiRoutes?(ctx: ApiRouteRegistrationHookContext): PluginRouteApp | undefined;
  resolveOAuthAccount?(
    ctx: ResolveOAuthAccountHookContext,
  ):
    | Promise<PluginProviderAccount | undefined>
    | PluginProviderAccount
    | undefined;
  findAccount?(
    ctx: FindAccountHookContext,
  ): Promise<PluginProviderAccount | undefined>;
  searchUsers?(
    ctx: SearchUsersHookContext,
  ): Promise<PluginProviderAccount[]> | PluginProviderAccount[];
  routes?(ctx: RouteRegistrationHookContext): PluginRoute[];
  sandboxPrepare?(ctx: SandboxPrepareHookContext): Promise<void> | void;
  workspacePrepare?(
    ctx: WorkspacePrepareHookContext,
  ): Promise<WorkspaceFinalize | void> | WorkspaceFinalize | void;
  slackFooterLink?(
    ctx: SlackFooterLinkHookContext,
  ): SlackFooterLink | undefined;
  formatMarkdown?(ctx: FormatMarkdownHookContext): string;
  tools?(): Record<string, PluginToolDefinition>;
  disabledTools?(ctx: ToolRegistrationHookContext): Record<string, string>;
}
