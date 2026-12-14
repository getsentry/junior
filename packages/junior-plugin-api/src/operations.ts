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
import type { PluginThreadAnnotations } from "./annotations";
import type {
  PluginThreadEventReader,
  PluginThreadEventStats,
} from "./thread-events";
import type { PluginCodeChanges } from "./code";
import type { PluginThreadChanges } from "./thread-changes";
import type { PluginHttpCache } from "./http-cache";
import type { PluginThreadInboxItems } from "./inbox-items";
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
     * Start a public Thread for one person. Each call counts toward the
     * dispatch limit of this heartbeat. See the route context version.
     */
    dispatchForIdentity(
      options: IdentityDispatchOptions,
    ): Promise<IdentityDispatchResult>;
  };
  /** Thread annotations, as from a plugin route. */
  annotations: PluginThreadAnnotations;
  /** Junior's native code index, as from a plugin route. */
  codeChanges: PluginCodeChanges;
  /** Annotation and Inbox item changes in one write, as from a plugin route. */
  threadChanges: PluginThreadChanges;
  /** Host embedder bound to the configured embedding model. */
  embedder: PluginEmbedder;
  /** Publish events, as from a plugin route. */
  events: EventPublisher;
  nowMs: number;
  /** Inbox items, as from a plugin route. */
  inboxItems: PluginThreadInboxItems;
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
   * Bounded Thread candidates selected by the host, with the child
   * Threads of candidate roots. Work in a child counts for its root.
   */
  threadIds: string[];
}

export interface UnfinishedWorkResult {
  /** Candidate Threads that have plugin-owned work to finish. */
  threadIds: string[];
  /**
   * Candidate Threads that have any associated plugin-owned work,
   * finished or unfinished. Omit when the plugin cannot distinguish assignment.
   *
   * The host uses this with unfinished work and finish times to set feed
   * `isPriority`. Finished assigned work stays out of Priority unless the
   * Thread has activity after the finish time.
   */
  assignedThreadIds?: string[];
  /**
   * Latest time when all known work finished, keyed by Thread id.
   * ISO-8601 timestamps. Used with Thread activity to decide whether
   * finished work still belongs in Priority, and whether auto-archive may
   * archive the Thread for users who turned it on.
   */
  finishedWorkAtByThreadId?: Record<string, string>;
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
  eventStats: PluginThreadEventStats;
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
     * Start a public Thread for one person, as if they sent `input` from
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
  annotations: PluginThreadAnnotations;
  /** Provider-neutral boundary for Junior's native code index. */
  codeChanges: PluginCodeChanges;
  /** Annotation and Inbox item changes that readers must see together. */
  threadChanges: PluginThreadChanges;
  /** Core-owned delivery boundary for provider webhook events. */
  events: EventPublisher;
  /** Junior's HTTP cache, for reads with a token that the plugin minted. */
  httpCache: PluginHttpCache;
  /** Inbox items that the plugin adds and closes from its events. */
  inboxItems: PluginThreadInboxItems;
  /** Plugin-namespaced state, the same as in heartbeats. */
  state: PluginState;
  /**
   * Start a task with a `payload` schema from this plugin's `tasks`. Use it
   * when a write fails and must run again after the route returns.
   */
  tasks: PluginTaskStarter;
  users: PluginUsers;
}

/** One file that core stores as a Thread attachment. */
export interface PluginMessageFile {
  /** Streamed once. Its length must equal `bytes`. */
  body: ReadableStream<Uint8Array>;
  bytes: number;
  contentType: string;
  filename: string;
}

/** The Thread that a signed-in person sends to through a plugin page. */
export interface PluginWebMessageTarget {
  /** The request context that core passed to the plugin route. */
  context: PluginApiRouteRequestContext | undefined;
  threadId: string;
}

/** A Message that one signed-in person sends through a plugin page. */
export interface PluginWebMessage extends PluginWebMessageTarget {
  files: PluginMessageFile[];
  /** A retry with the same key sends nothing new. */
  idempotencyKey: string;
  message: string;
}

/** `error` is safe to show to the person. */
export type PluginWebMessageRejection = { error: string; status: "rejected" };

export type PluginWebMessageCheck =
  | {
      status: "ok";
      title: string | undefined;
      visibility: "private" | "public";
    }
  | PluginWebMessageRejection;

export type PluginWebMessageResult =
  | { status: "accepted" | "duplicate" }
  | PluginWebMessageRejection;

/** Dashboard Messages that a plugin route sends for the signed-in person. */
export interface PluginWebMessages {
  /**
   * Check that the signed-in person can add a Message to the Thread, before
   * they do work for it. `title` and `visibility` let the page name where
   * the Message goes.
   */
  check(target: PluginWebMessageTarget): Promise<PluginWebMessageCheck>;
  /**
   * Send a Message with files, like a dashboard send with uploads: the person
   * must be able to add messages to the Thread. Core stores each file as a
   * Thread attachment, and the Message starts or steers a Turn.
   */
  send(message: PluginWebMessage): Promise<PluginWebMessageResult>;
}

export interface ApiRouteRegistrationHookContext extends PluginContext {
  threadEvents: PluginThreadEventReader;
  eventStats: PluginThreadEventStats;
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

export interface SlackFooterLink {
  url: string;
}

export interface SlackFooterLinkHookContext extends PluginContext {
  threadId: string;
}
