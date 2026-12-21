import * as z from "zod";
import type { PluginContext } from "./context";
import type { PluginEgress } from "./tools";
import { nonBlankStringSchema, pluginCredentialSubjectSchema } from "./schemas";

const pluginProviderNameSchema = z.string().regex(/^[a-z][a-z0-9-]*$/);
const pluginGrantNameSchema = z.string().regex(/^[a-z][a-z0-9.-]*$/);
const pluginGrantAccessSchema = z.union([
  z.literal("read"),
  z.literal("write"),
]);

export const pluginAuthorizationSchema = z
  .object({
    provider: pluginProviderNameSchema,
    scope: nonBlankStringSchema.optional(),
    type: z.literal("oauth"),
  })
  .strict();

export const pluginProviderAccountSchema = z
  .object({
    displayName: nonBlankStringSchema.optional(),
    handle: nonBlankStringSchema.optional(),
    id: nonBlankStringSchema,
    label: nonBlankStringSchema.optional(),
    url: nonBlankStringSchema.optional(),
    verifiedEmails: z.array(nonBlankStringSchema).optional(),
  })
  .strict();

export const pluginStoredTokensSchema = z
  .object({
    account: pluginProviderAccountSchema.optional(),
    accessToken: nonBlankStringSchema,
    expiresAt: z.number().finite().optional(),
    refreshToken: nonBlankStringSchema,
    refreshTokenExpiresAt: z.number().finite().optional(),
    scope: nonBlankStringSchema.optional(),
  })
  .strict();

export const pluginAuditAttributesSchema = z.record(
  z.string().regex(/^app\.[a-z0-9_]+(?:\.[a-z0-9_]+)+$/),
  z.union([z.string(), z.boolean(), z.array(z.string())]),
);

export const pluginGrantSchema = z
  .object({
    access: pluginGrantAccessSchema,
    auditAttributes: pluginAuditAttributesSchema.optional(),
    leaseScope: nonBlankStringSchema.optional(),
    name: pluginGrantNameSchema,
    reason: nonBlankStringSchema.optional(),
    requirements: z.array(nonBlankStringSchema).min(1).optional(),
  })
  .strict();

export const pluginCredentialHeaderTransformSchema = z
  .object({
    domain: z.string().min(1),
    headers: z
      .record(z.string(), z.string())
      .refine((headers) => Object.keys(headers).length > 0),
  })
  .strict();

export const pluginCredentialLeaseSchema = z
  .object({
    account: pluginProviderAccountSchema.optional(),
    authorization: pluginAuthorizationSchema.optional(),
    expiresAt: z.string().refine((value) => Number.isFinite(Date.parse(value))),
    headerTransforms: z.array(pluginCredentialHeaderTransformSchema).min(1),
  })
  .strict();

export const pluginCredentialResultSchema = z.discriminatedUnion("type", [
  z
    .object({
      lease: pluginCredentialLeaseSchema,
      type: z.literal("lease"),
    })
    .strict(),
  z
    .object({
      authorization: pluginAuthorizationSchema.optional(),
      message: nonBlankStringSchema,
      type: z.literal("needed"),
    })
    .strict(),
  z
    .object({
      message: nonBlankStringSchema,
      type: z.literal("unavailable"),
    })
    .strict(),
]);

export type PluginCredentialSubject = z.output<
  typeof pluginCredentialSubjectSchema
>;

export type PluginGrantAccess = z.output<typeof pluginGrantAccessSchema>;

export type PluginAuthorization = z.output<typeof pluginAuthorizationSchema>;

export class EgressAuthRequired extends Error {
  authorization?: PluginAuthorization | undefined;

  constructor(
    message: string,
    options?: {
      authorization?: PluginAuthorization;
      cause?: unknown;
    },
  ) {
    super(message, { cause: options?.cause });
    this.name = "EgressAuthRequired";
    this.authorization = options?.authorization;
  }
}

export class EgressPolicyDenied extends Error {
  readonly auditAttributes?: PluginAuditAttributes;

  constructor(
    message: string,
    options?: { auditAttributes?: PluginAuditAttributes; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = "EgressPolicyDenied";
    if (options?.auditAttributes) {
      this.auditAttributes = options.auditAttributes;
    }
  }
}

export type PluginAuditAttributes = z.output<
  typeof pluginAuditAttributesSchema
>;

export type PluginProviderAccount = z.output<
  typeof pluginProviderAccountSchema
>;

export type PluginGrant = z.output<typeof pluginGrantSchema>;

export interface PluginGitRefUpdate {
  deletes: boolean;
  ref: string;
}

export type PluginGitPushUnreadableReason =
  | "gzip"
  | "malformed"
  | "signed"
  | "unterminated";

export type PluginGitPush =
  | { kind: "commands"; updates: PluginGitRefUpdate[] }
  | { kind: "unreadable"; reason: PluginGitPushUnreadableReason };

export interface PluginGraphqlField {
  arguments: string[];
  name: string;
}

export interface PluginGraphqlOperation {
  fields: PluginGraphqlField[];
  name?: string;
  rootFields: string[];
  type: "mutation" | "query" | "subscription";
}

export type PluginGraphqlUnreadableReason =
  | "document"
  | "gzip"
  | "json"
  | "operation"
  | "query"
  | "too-large";

export type PluginGraphqlRequest =
  | { kind: "batch"; operations: PluginGraphqlOperation[] }
  | { kind: "operation"; operation: PluginGraphqlOperation }
  | { kind: "unreadable"; reason: PluginGraphqlUnreadableReason };

export interface PluginEgressRequest {
  bodyText?: string;
  threadId?: string;
  gitPush?: PluginGitPush;
  graphql?: PluginGraphqlRequest;
  method: string;
  operation?: string;
  url: string;
  withoutCredential?: true;
}

export interface EgressHookContext extends PluginContext {
  request: PluginEgressRequest;
}

export interface PluginEgressResponse {
  headers: Headers;
  readText(maxBytes: number): Promise<string | undefined>;
  status: number;
}

export interface EgressResponseHookContext extends PluginContext {
  grant: PluginGrant;
  permissionDenied(message: string): void;
  request: Omit<PluginEgressRequest, "bodyText" | "gitPush" | "graphql">;
  response: PluginEgressResponse;
}

export type PluginCredentialHeaderTransform = z.output<
  typeof pluginCredentialHeaderTransformSchema
>;

export type PluginCredentialLease = z.output<
  typeof pluginCredentialLeaseSchema
>;

export type PluginCredentialResult = z.output<
  typeof pluginCredentialResultSchema
>;

export type PluginCredentialActor =
  | {
      platform: "system";
      name: string;
    }
  | {
      type: "user";
      userId: string;
    };

export interface PluginResolvedCredentialUser {
  type: "user";
  userId: string;
}

export type PluginStoredTokens = z.output<typeof pluginStoredTokensSchema>;

export interface PluginUserTokenSlot {
  get(): Promise<PluginStoredTokens | undefined>;
  set(tokens: PluginStoredTokens): Promise<void>;
  withRefresh<T>(callback: () => Promise<T>): Promise<T>;
  userId: string;
}

export interface PluginTokenStore {
  credentialSubject?: PluginUserTokenSlot;
  currentUser?: PluginUserTokenSlot;
}

export interface FindAccountHookContext extends PluginContext {
  handle: string;
}

export interface SearchUsersHookContext extends PluginContext {
  egress: PluginEgress;
  query: string;
}

export interface ResolveOAuthAccountHookContext extends PluginContext {
  tokens: PluginStoredTokens;
  tokenResponse: Record<string, unknown>;
}

export interface IssueCredentialHookContext extends PluginContext {
  actor: PluginCredentialActor;
  credentialSubject?: PluginResolvedCredentialUser;
  grant: PluginGrant;
  tokens: PluginTokenStore;
}
