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

export interface PluginUsers {
  readIdentity(
    identityId: string,
  ): Promise<{ identity: Identity; user?: User } | undefined>;
  findLinkedIdentityIds(
    handles: readonly string[],
  ): Promise<Map<string, string>>;
}

export interface HeartbeatHookContext extends PluginContext {
  agent: {
    dispatch(options: DispatchOptions): Promise<DispatchResult>;
    get(id: string): Promise<Dispatch | undefined>;
    dispatchForIdentity(
      options: IdentityDispatchOptions,
    ): Promise<IdentityDispatchResult>;
  };
  annotations: PluginThreadAnnotations;
  codeChanges: PluginCodeChanges;
  threadChanges: PluginThreadChanges;
  embedder: PluginEmbedder;
  events: EventPublisher;
  nowMs: number;
  inboxItems: PluginThreadInboxItems;
  state: PluginState;
  users: PluginUsers;
  tasks: PluginTaskStarter;
}

export interface HeartbeatResult {
  dispatchCount?: number;
}

export interface UnfinishedWorkHookContext extends PluginContext {
  codeChanges: PluginCodeChanges;
  threadIds: string[];
}

export interface UnfinishedWorkResult {
  threadIds: string[];
  assignedThreadIds?: string[];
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

export interface ProfileReportHookContext extends PluginContext {
  nowMs: number;
  state: PluginReadState;
  subject: User;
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

export type PluginRouteApp = {
  fetch(
    request: Request,
    context?: PluginApiRouteRequestContext,
  ): Promise<Response> | Response;
};

export interface RouteRegistrationHookContext extends PluginContext {
  agent: {
    dispatchForIdentity(
      options: IdentityDispatchOptions,
    ): Promise<IdentityDispatchResult>;
  };
  annotations: PluginThreadAnnotations;
  codeChanges: PluginCodeChanges;
  threadChanges: PluginThreadChanges;
  events: EventPublisher;
  httpCache: PluginHttpCache;
  inboxItems: PluginThreadInboxItems;
  state: PluginState;
  tasks: PluginTaskStarter;
  users: PluginUsers;
}

export interface PluginMessageFile {
  body: ReadableStream<Uint8Array>;
  bytes: number;
  contentType: string;
  filename: string;
}

export interface PluginWebMessageTarget {
  context: PluginApiRouteRequestContext | undefined;
  threadId: string;
}

export interface PluginWebMessage extends PluginWebMessageTarget {
  files: PluginMessageFile[];
  idempotencyKey: string;
  message: string;
}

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

export interface PluginWebMessages {
  check(target: PluginWebMessageTarget): Promise<PluginWebMessageCheck>;
  send(message: PluginWebMessage): Promise<PluginWebMessageResult>;
}

export interface ApiRouteRegistrationHookContext extends PluginContext {
  threadEvents: PluginThreadEventReader;
  eventStats: PluginThreadEventStats;
  messages: PluginWebMessages;
  users: {
    resolve(email: string): Promise<User | undefined>;
  };
}

export const pluginApiRouteRequestContextSchema = z
  .object({
    auth: z
      .object({
        user: z
          .object({
            email: z.string().nullable().optional(),
            emailVerified: z.boolean().optional(),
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
