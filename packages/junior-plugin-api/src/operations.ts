import * as z from "zod";
import type { Identity, PluginContext, PluginEmbedder, User } from "./context";
import type {
  Dispatch,
  DispatchOptions,
  DispatchResult,
  IdentityDispatchOptions,
  IdentityDispatchResult,
} from "./dispatch";
import { nonBlankStringSchema } from "./schemas";
import type { PluginReadState, PluginState } from "./state";
import type { EventPublisher } from "./events";
import type { PluginConversationAnnotations } from "./annotations";
import type {
  PluginConversationEventReader,
  PluginConversationEventStats,
} from "./conversation-events";
import type { PluginCodeChanges } from "./code";
import type { PluginConversationChanges } from "./conversation-changes";
import type { PluginHttpCache } from "./http-cache";
import type { PluginConversationInboxItems } from "./inbox-items";
import type { PluginTaskStarter } from "./tasks";

/** People that a plugin reads outside a Turn. */
export interface PluginUsers {
  /**
   * Read one stored identity and the user it links to now, with every
   * identity of that user. A plugin that saved an identity id uses this to
   * find the person's other linked accounts later.
   */
  readIdentity(
    identityId: string,
  ): Promise<{ identity: Identity; user?: User } | undefined>;
  /**
   * Find the people who linked these accounts of the plugin's provider,
   * such as GitHub logins, through account linking. Return each handle in
   * lower case with the id of the one user Identity that linked it. Leave
   * out a handle that nobody linked, or that two people linked.
   */
  findLinkedIdentityIds(
    handles: readonly string[],
  ): Promise<Map<string, string>>;
}

export interface HeartbeatHookContext extends PluginContext {
  agent: {
    dispatch(options: DispatchOptions): Promise<DispatchResult>;
    get(id: string): Promise<Dispatch | undefined>;
    /**
     * Start a public Conversation for one person. Each call counts toward the
     * dispatch limit of this heartbeat. See the route context version.
     */
    dispatchForIdentity(
      options: IdentityDispatchOptions,
    ): Promise<IdentityDispatchResult>;
  };
  /** Conversation annotations, as from a plugin route. */
  annotations: PluginConversationAnnotations;
  /** Junior's native code index, as from a plugin route. */
  codeChanges: PluginCodeChanges;
  /** Annotation and Inbox item changes in one write, as from a plugin route. */
  conversationChanges: PluginConversationChanges;
  /** Host embedder bound to the configured embedding model. */
  embedder: PluginEmbedder;
  /** Publish events, as from a plugin route. */
  events: EventPublisher;
  nowMs: number;
  /** Inbox items, as from a plugin route. */
  inboxItems: PluginConversationInboxItems;
  state: PluginState;
  /** People, as from a plugin route. */
  users: PluginUsers;
  /** Start this plugin's tasks, as from a plugin route. */
  tasks: PluginTaskStarter;
}

export interface HeartbeatResult {
  dispatchCount?: number;
}

export interface UnfinishedWorkHookContext extends PluginContext {
  /** Junior's native code index, as from a plugin route. */
  codeChanges: PluginCodeChanges;
  /**
   * Bounded conversation candidates selected by the host, with the child
   * conversations of candidate roots. Work in a child counts for its root.
   */
  conversationIds: string[];
}

export interface UnfinishedWorkResult {
  /** Candidate conversations that have plugin-owned work to finish. */
  conversationIds: string[];
  /**
   * Candidate conversations that have any associated plugin-owned work,
   * finished or unfinished. Omit when the plugin cannot distinguish assignment.
   *
   * The host uses this with unfinished work and finish times to set feed
   * `isPriority`. Finished assigned work stays out of Priority unless the
   * conversation has activity after the finish time.
   */
  assignedConversationIds?: string[];
  /**
   * Latest time when all known work finished, keyed by conversation id.
   * ISO-8601 timestamps. Used with conversation activity to decide whether
   * finished work still belongs in Priority, and whether auto-archive may
   * archive the conversation for users who turned it on.
   */
  finishedWorkAtByConversationId?: Record<string, string>;
}

export type PluginOperationalTone = "danger" | "good" | "neutral" | "warning";

export interface PluginOperationalMetric {
  label: string;
  tone?: PluginOperationalTone;
  value: string;
}

export interface PluginOperationalField {
  key: string;
  label: string;
}

export interface PluginOperationalRecord {
  id: string;
  tone?: PluginOperationalTone;
  values: Record<string, string>;
}

export interface PluginOperationalRecordSet {
  fields?: PluginOperationalField[];
  emptyText?: string;
  records?: PluginOperationalRecord[];
  title: string;
}

export interface PluginOperationalChartSeries {
  format?: "usd";
  key: string;
  label: string;
  tone?: PluginOperationalTone;
}

export interface PluginOperationalChartCategory {
  id: string;
  label: string;
  values: Record<string, number>;
}

export interface PluginOperationalBarChartWidget {
  categories: PluginOperationalChartCategory[];
  description?: string;
  emptyText?: string;
  id: string;
  series: PluginOperationalChartSeries[];
  timeRangeDays?: Array<1 | 7 | 30 | 90>;
  title: string;
  type: "bar_chart";
}

export interface PluginOperationalReportContent {
  generatedAt?: string;
  metrics?: PluginOperationalMetric[];
  recordSets?: PluginOperationalRecordSet[];
  title?: string;
  widgets?: PluginOperationalBarChartWidget[];
}

export interface PluginOperationalReport extends PluginOperationalReportContent {
  pluginName: string;
}

export interface OperationalReportHookContext extends PluginContext {
  eventStats: PluginConversationEventStats;
  nowMs: number;
  state: PluginReadState;
}

/** Read-only context for one person-scoped plugin report on a profile page. */
export interface ProfileReportHookContext extends PluginContext {
  nowMs: number;
  state: PluginReadState;
  /** Canonical user for the profile being viewed. */
  subject: User;
  /** Canonical user for the authenticated viewer. */
  viewer: User;
}

export type PluginRouteMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "HEAD"
  | "OPTIONS"
  | "ALL";

export type PluginRouteHandler = {
  bivarianceHack(request: Request): Promise<Response> | Response;
}["bivarianceHack"];

export interface PluginRoute {
  handler: PluginRouteHandler;
  method?: PluginRouteMethod | PluginRouteMethod[];
  path: string;
}

/** Fetch-compatible plugin HTTP app mounted by Junior. */
export type PluginRouteApp = {
  fetch(
    request: Request,
    context?: PluginApiRouteRequestContext,
  ): Promise<Response> | Response;
};

export interface RouteRegistrationHookContext extends PluginContext {
  agent: {
    /**
     * Start a public Conversation for one person, as if they sent `input` from
     * the dashboard. It has no Slack Destination. Core starts work only when
     * the person maps to exactly one current Slack member on the allowed
     * domains: through an Identity of this plugin's provider that the OAuth
     * account-linking flow linked, or through a verified email that is the
     * User's primary email and the member's Slack email. Otherwise it returns
     * `not_linked` and calls no model.
     */
    dispatchForIdentity(
      options: IdentityDispatchOptions,
    ): Promise<IdentityDispatchResult>;
  };
  annotations: PluginConversationAnnotations;
  /** Provider-neutral boundary for Junior's native code index. */
  codeChanges: PluginCodeChanges;
  /** Annotation and Inbox item changes that readers must see together. */
  conversationChanges: PluginConversationChanges;
  /** Core-owned delivery boundary for provider webhook events. */
  events: EventPublisher;
  /** Junior's HTTP cache, for reads with a token that the plugin minted. */
  httpCache: PluginHttpCache;
  /** Inbox items that the plugin adds and closes from its events. */
  inboxItems: PluginConversationInboxItems;
  /** Plugin-namespaced state, the same as in heartbeats. */
  state: PluginState;
  /**
   * Start a task with a `payload` schema from this plugin's `tasks`. Use it
   * when a write fails and must run again after the route returns.
   */
  tasks: PluginTaskStarter;
  users: PluginUsers;
}

/** One file that core stores as a Conversation attachment. */
export interface PluginMessageFile {
  /** Streamed once. Its length must equal `bytes`. */
  body: ReadableStream<Uint8Array>;
  bytes: number;
  contentType: string;
  filename: string;
}

/** A Message that one signed-in person sends through a plugin page. */
export interface PluginWebMessage {
  conversationId: string;
  files: PluginMessageFile[];
  /** A retry with the same key sends nothing new. */
  idempotencyKey: string;
  message: string;
  /** Verified email of the signed-in person who sends it. */
  userEmail: string;
}

export type PluginWebMessageResult =
  | { status: "accepted" | "duplicate" }
  /** `error` is safe to show to the person. */
  | { error: string; status: "rejected" };

/** Dashboard Messages that a plugin route sends for the signed-in person. */
export interface PluginWebMessages {
  /**
   * Send a Message with files, like a dashboard send with uploads: the person
   * must be able to add messages to the Conversation. Core stores each file
   * as a Conversation attachment, and the Message starts or steers a Turn.
   */
  send(message: PluginWebMessage): Promise<PluginWebMessageResult>;
}

export interface ApiRouteRegistrationHookContext extends PluginContext {
  conversationEvents: PluginConversationEventReader;
  eventStats: PluginConversationEventStats;
  messages: PluginWebMessages;
  users: {
    /** Resolve or create the canonical user for one verified email. */
    resolve(email: string): Promise<User | undefined>;
  };
}

/** Per-request context Junior passes to authenticated plugin product API routes. */
export const pluginApiRouteRequestContextSchema = z
  .object({
    auth: z
      .object({
        user: z
          .object({
            email: z.string().nullable().optional(),
            emailVerified: z.boolean().optional(),
            /** Junior-wide admin role, read from the user record on each request. */
            isAdmin: z.boolean(),
            name: z.string().nullable().optional(),
          })
          .strict(),
      })
      .strict(),
    pluginName: nonBlankStringSchema,
  })
  .strict();

export type PluginApiRouteRequestContext = z.output<
  typeof pluginApiRouteRequestContextSchema
>;

export interface SlackConversationLink {
  url: string;
}

export interface SlackConversationLinkHookContext extends PluginContext {
  conversationId: string;
}
