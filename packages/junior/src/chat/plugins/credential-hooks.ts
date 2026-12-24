import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import { createPluginCache } from "@/chat/plugins/cache";
import {
  pluginAuthorizationSchema,
  pluginCredentialResultSchema,
  pluginGrantSchema,
  pluginProviderAccountSchema,
  type PluginAuthorization,
  type PluginCredentialActor,
  type PluginCredentialResult,
  type PluginGitPush,
  type PluginGraphqlRequest,
  type PluginGrant,
  type PluginProviderAccount,
} from "@sentry/junior-plugin-api";
import type {
  StoredTokens,
  UserTokenStore,
} from "@/chat/credentials/user-token-store";
import { createPluginLogger } from "@/chat/plugins/logging";

interface SafeSchema<T> {
  safeParse(value: unknown):
    | {
        data: T;
        success: true;
      }
    | {
        success: false;
      };
}

function parseSchema<T>(
  schema: SafeSchema<T>,
  value: unknown,
  message: string,
): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new Error(message);
  }
  return result.data;
}

function parseAuthorization(
  value: unknown,
  pluginName: string,
): PluginAuthorization | undefined {
  if (value === undefined) {
    return undefined;
  }
  const authorization = parseSchema(
    pluginAuthorizationSchema,
    value,
    `Plugin "${pluginName}" grant authorization is invalid`,
  );
  if (authorization.provider !== pluginName) {
    throw new Error(
      `Plugin "${pluginName}" grant authorization provider must match the issuing plugin`,
    );
  }
  return authorization;
}

function parseGrant(value: unknown, pluginName: string): PluginGrant {
  return parseSchema(
    pluginGrantSchema,
    value,
    `Plugin "${pluginName}" grantForEgress returned an invalid grant`,
  );
}

function pluginFor(app: Pick<PluginsContext, "plugins">, provider: string) {
  return app.plugins.find((candidate) => candidate.manifest.name === provider);
}

function basePluginContext(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  plugin: NonNullable<ReturnType<typeof pluginFor>>,
) {
  const pluginName = plugin.manifest.name;
  return {
    plugin: { name: pluginName },
    cache: createPluginCache(app, pluginName),
    log: createPluginLogger(pluginName),
    db: app.sql.db(),
  };
}

function parseCredentialResult(
  value: unknown,
  pluginName: string,
): PluginCredentialResult {
  const result = parseSchema(
    pluginCredentialResultSchema,
    value,
    `Plugin "${pluginName}" issueCredential result is invalid`,
  );
  if (result.type === "lease") {
    parseAuthorization(result.lease.authorization, pluginName);
    return result;
  }
  if (result.type === "unavailable") {
    return result;
  }
  parseAuthorization(result.authorization, pluginName);
  return result;
}

export interface EgressGrantInput {
  bodyText?: string;
  threadId?: string;
  gitPush?: PluginGitPush;
  graphql?: PluginGraphqlRequest;
  method: string;
  operation?: string;
  provider: string;
  upstreamUrl: URL;
  withoutCredential?: true;
}

export async function selectPluginGrant(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  input: EgressGrantInput,
): Promise<PluginGrant | undefined> {
  const plugin = pluginFor(app, input.provider);
  const hook = plugin?.hooks?.grantForEgress;
  if (!plugin || !hook) {
    return undefined;
  }
  const result = await hook({
    ...basePluginContext(app, plugin),
    request: {
      ...(input.bodyText !== undefined
        ? { bodyText: input.bodyText }
        : undefined),
      ...(input.threadId ? { threadId: input.threadId } : undefined),
      ...(input.gitPush ? { gitPush: input.gitPush } : undefined),
      ...(input.graphql ? { graphql: input.graphql } : undefined),
      method: input.method,
      ...(input.operation ? { operation: input.operation } : undefined),
      url: input.upstreamUrl.toString(),
      ...(input.withoutCredential ? { withoutCredential: true } : undefined),
    },
  });
  return result === undefined
    ? undefined
    : parseGrant(result, plugin.manifest.name);
}

export interface EgressResponseInput {
  threadId?: string;
  grant: PluginGrant;
  method: string;
  operation?: string;
  provider: string;
  response: {
    headers: Headers;
    readText(maxBytes: number): Promise<string | undefined>;
    status: number;
  };
  upstreamUrl: URL;
}

export interface EgressResponseEffects {
  permissionDenied?: {
    message: string;
  };
}

export async function onPluginEgressResponse(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  input: EgressResponseInput,
): Promise<EgressResponseEffects> {
  const plugin = pluginFor(app, input.provider);
  const hook = plugin?.hooks?.onEgressResponse;
  if (!plugin || !hook) {
    return {};
  }
  let permissionDenied: { message: string } | undefined;
  await hook({
    ...basePluginContext(app, plugin),
    grant: input.grant,
    permissionDenied(message) {
      const trimmed = message.trim();
      if (!trimmed) {
        throw new Error(
          `Plugin "${plugin.manifest.name}" onEgressResponse permissionDenied message is empty`,
        );
      }
      permissionDenied = { message: trimmed };
    },
    request: {
      ...(input.threadId ? { threadId: input.threadId } : undefined),
      method: input.method,
      ...(input.operation ? { operation: input.operation } : undefined),
      url: input.upstreamUrl.toString(),
    },
    response: input.response,
  });
  return permissionDenied ? { permissionDenied } : {};
}

export function hasEgressCredentialHooks(
  app: Pick<PluginsContext, "plugins">,
  provider: string,
): boolean {
  const hooks = pluginFor(app, provider)?.hooks;
  return Boolean(hooks?.grantForEgress || hooks?.issueCredential);
}

export interface IssueCredentialInput {
  actor: PluginCredentialActor;
  credentialSubject?: {
    type: "user";
    userId: string;
  };
  grant: PluginGrant;
  provider: string;
  userTokenStore: UserTokenStore;
}

export function getOAuthAccountProviders(
  app: Pick<PluginsContext, "plugins">,
): string[] {
  return app.plugins
    .filter((plugin) => Boolean(plugin.hooks?.resolveOAuthAccount))
    .map((plugin) => plugin.manifest.name);
}

export async function resolvePluginOAuthAccount(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  input: {
    provider: string;
    tokenResponse: Record<string, unknown>;
    tokens: StoredTokens;
  },
): Promise<PluginProviderAccount | undefined> {
  const plugin = pluginFor(app, input.provider);
  const hook = plugin?.hooks?.resolveOAuthAccount;
  if (!plugin || !hook) {
    return undefined;
  }
  const account = await hook({
    ...basePluginContext(app, plugin),
    tokenResponse: input.tokenResponse,
    tokens: input.tokens,
  });
  return account === undefined
    ? undefined
    : parseSchema(
        pluginProviderAccountSchema,
        account,
        `Plugin "${plugin.manifest.name}" resolveOAuthAccount returned an invalid account`,
      );
}

export async function issuePluginCredential(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins">,
  input: IssueCredentialInput,
): Promise<PluginCredentialResult> {
  const plugin = pluginFor(app, input.provider);
  const hook = plugin?.hooks?.issueCredential;
  if (!plugin || !hook) {
    throw new Error(`Plugin "${input.provider}" has no issueCredential hook`);
  }
  const currentUserId = "type" in input.actor ? input.actor.userId : undefined;
  const credentialSubjectUserId = input.credentialSubject?.userId;
  const result = await hook({
    ...basePluginContext(app, plugin),
    actor: input.actor,
    grant: input.grant,
    ...(input.credentialSubject
      ? { credentialSubject: input.credentialSubject }
      : undefined),
    tokens: {
      ...(currentUserId
        ? {
            currentUser: {
              userId: currentUserId,
              get: async () =>
                await input.userTokenStore.get(
                  currentUserId,
                  plugin.manifest.name,
                ),
              set: async (tokens) => {
                await input.userTokenStore.set(
                  currentUserId,
                  plugin.manifest.name,
                  tokens,
                );
              },
              withRefresh: async (callback) =>
                await input.userTokenStore.withRefresh(
                  currentUserId,
                  plugin.manifest.name,
                  callback,
                ),
            },
          }
        : undefined),
      ...(credentialSubjectUserId
        ? {
            credentialSubject: {
              userId: credentialSubjectUserId,
              get: async () =>
                await input.userTokenStore.get(
                  credentialSubjectUserId,
                  plugin.manifest.name,
                ),
              set: async (tokens) => {
                await input.userTokenStore.set(
                  credentialSubjectUserId,
                  plugin.manifest.name,
                  tokens,
                );
              },
              withRefresh: async (callback) =>
                await input.userTokenStore.withRefresh(
                  credentialSubjectUserId,
                  plugin.manifest.name,
                  callback,
                ),
            },
          }
        : undefined),
    },
  });
  return parseCredentialResult(result, plugin.manifest.name);
}
