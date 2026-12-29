import type { PluginsContext } from "@/chat/plugins/context";
import type {
  AuthorTrust,
  EventAuthorFacts,
  UntrustedReason,
} from "@/chat/author-trust";
import type { BaseContext } from "@/base-context";
import type { StateAdapter } from "chat";
import * as z from "zod";
import {
  CACHE_LOAD_TIMEOUT_MS,
  type Event,
  type EventAuthor,
  type PluginProviderAccount,
  type SlackActor,
} from "@sentry/junior-plugin-api";
import type { EventAuthorText } from "@/chat/identities/author-text";
import { createSlackActor } from "@/chat/actor";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { isNativeIdentityProvider } from "@/records/identity";
import {
  findLinkedSlackUser,
  findSlackUserByPrimaryEmail,
  hasIdentityAt,
  hasLinkedUser,
  upsertLinkedIdentity,
  type LinkedSlackUser,
} from "@/chat/identities/sql";
import { findPluginAccount } from "@/chat/identities/plugin-account";
import { logException, logInfo, logWarn } from "@/chat/logging";
import { parseSlackUserId, type SlackUserId } from "@/chat/slack-format/ids";
import type {
  SlackUserProfile,
  SlackWorkspaceContext,
} from "@/chat/slack-workspace";
import { createCache } from "@/chat/state/cache";
import { mapBounded } from "@/fan-out";

const emailSchema = z.string().trim().toLowerCase().pipe(z.email());

export function parseEmail(
  value: unknown,
): { email: string; domain: string } | undefined {
  const parsed = emailSchema.safeParse(value);
  if (!parsed.success) return undefined;
  const email = parsed.data;
  return { email, domain: email.slice(email.lastIndexOf("@") + 1) };
}

export function isAllowedDomain(
  domain: string | undefined,
  options: {
    allowedDomains: readonly string[];
    ifNoDomains: "allow" | "deny";
  },
): boolean {
  if (options.allowedDomains.length === 0) {
    return options.ifNoDomains === "allow";
  }
  const normalized = domain?.trim().toLowerCase();
  return normalized ? options.allowedDomains.includes(normalized) : false;
}

export function isAllowedEmail(
  email: string | undefined,
  allowedEmails: readonly string[] | undefined,
): boolean {
  if (!allowedEmails) return true;
  const normalized = email?.trim().toLowerCase();
  return normalized ? allowedEmails.includes(normalized) : false;
}

type TrustContext = Pick<BaseContext, "config" | "sql" | "state"> &
  Pick<PluginsContext, "plugins"> &
  SlackWorkspaceContext;

type Decision =
  | { trusted: true; actor?: SlackActor; user?: LinkedSlackUser["user"] }
  | { trusted: false; reason: UntrustedReason };

function isCoreIdentityProvider(provider: string): boolean {
  return provider === "junior" || isNativeIdentityProvider(provider);
}

function slackProfileRejection(
  app: Pick<BaseContext, "config">,
  profile: { email?: string },
): "domain_not_allowed" | "email_not_allowed" | undefined {
  const email = profile.email?.trim();
  const separator = email?.lastIndexOf("@") ?? -1;
  const domainAllowed = isAllowedDomain(
    separator > 0 ? email?.slice(separator + 1) : undefined,
    {
      allowedDomains: app.config.trust.allowedDomains,
      ifNoDomains: "allow",
    },
  );
  if (domainAllowed && isAllowedEmail(email, app.config.trust.allowedEmails))
    return undefined;
  const reason = domainAllowed ? "email_not_allowed" : "domain_not_allowed";
  logWarn("slack.allowed_domain.rejected", {
    "app.reason": email ? reason : "missing_email",
  });
  return reason;
}

const SLACK_TRUSTED_TTL_MS = 5 * 60 * 1000;
const SLACK_UNTRUSTED_TTL_MS = 30 * 1000;

type ActiveMember = Pick<SlackUserProfile, "email" | "name" | "real_name">;

async function readActiveMember(
  app: Pick<BaseContext, "config" | "state"> & SlackWorkspaceContext,
  userId: SlackUserId,
  teamId: string,
): Promise<ActiveMember | null> {
  return await createCache(app.state, "core").getOrLoad(
    `slack:active-member:${teamId}:${userId}`,
    async () => {
      const member = await app.slackWorkspace.findActiveMember(
        userId,
        teamId,
        AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS),
      );
      const value: ActiveMember | null = member
        ? {
            email: member.email,
            name: member.name,
            real_name: member.real_name,
          }
        : null;
      return {
        value,
        ttlMs: value ? SLACK_TRUSTED_TTL_MS : SLACK_UNTRUSTED_TTL_MS,
      };
    },
  );
}

async function linkedMemberDecision(
  app: Pick<BaseContext, "config" | "state"> & SlackWorkspaceContext,
  args: {
    email?: string;
    linked: LinkedSlackUser | undefined;
    teamId: string;
  },
): Promise<Decision> {
  const userId = parseSlackUserId(args.linked?.slackUserId);
  if (!args.linked || !userId) {
    return { trusted: false, reason: "no_single_link" };
  }
  const member = await readActiveMember(app, userId, args.teamId);
  if (!member) return { trusted: false, reason: "inactive_member" };
  if (args.email && member.email?.trim().toLowerCase() !== args.email) {
    return { trusted: false, reason: "email_changed" };
  }
  const rejection = slackProfileRejection(app, member);
  if (rejection) return { trusted: false, reason: rejection };
  const fullName = member.real_name?.trim() || undefined;
  const userName = member.name?.trim() || undefined;
  return {
    trusted: true,
    actor: {
      platform: "slack",
      teamId: args.teamId,
      userId,
      ...(fullName ? { fullName } : undefined),
      ...(userName ? { userName } : undefined),
    },
    user: args.linked.user,
  };
}

async function findVerifiedAccount(
  app: TrustContext,
  provider: string,
  handle: string,
): Promise<PluginProviderAccount | undefined> {
  return app.config.trust.allowedDomains.length > 0
    ? await findPluginAccount(app, provider, handle)
    : undefined;
}

async function accountDecision(
  app: TrustContext,
  args: { handle?: string; provider: string; subjectId: string },
): Promise<Decision> {
  if (isCoreIdentityProvider(args.provider)) {
    return { trusted: false, reason: "core_provider" };
  }
  const teamId = await app.slackWorkspace.teamId();
  if (!teamId) return { trusted: false, reason: "no_workspace" };
  const account = {
    provider: args.provider,
    providerSubjectId: args.subjectId,
  };
  const linked = await findLinkedSlackUser(app.sql, {
    ...account,
    slackTeamId: teamId,
  });
  if (linked || !args.handle || (await hasLinkedUser(app.sql, account))) {
    return await linkedMemberDecision(app, { linked, teamId });
  }
  const found = await findVerifiedAccount(app, args.provider, args.handle);
  if (found?.id !== args.subjectId) {
    return { trusted: false, reason: "no_single_link" };
  }
  return await linkByVerifiedEmail(app, {
    account: found,
    provider: args.provider,
    teamId,
  });
}

async function linkByVerifiedEmail(
  app: Pick<BaseContext, "config" | "sql" | "state"> & SlackWorkspaceContext,
  args: { account: PluginProviderAccount; provider: string; teamId: string },
): Promise<Decision> {
  for (const value of args.account.verifiedEmails ?? []) {
    const parsed = parseEmail(value);
    if (
      !parsed ||
      !isAllowedDomain(parsed.domain, {
        allowedDomains: app.config.trust.allowedDomains,
        ifNoDomains: "deny",
      })
    ) {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- Stop at the first email that proves the person.
    const decision = await emailDecision(app, {
      email: parsed.email,
      teamId: args.teamId,
    });
    if (!decision.trusted || !decision.user) continue;
    if (
      // oxlint-disable-next-line no-await-in-loop -- Runs once, for the email that proved the person.
      await hasIdentityAt(app.sql, {
        provider: args.provider,
        userId: decision.user.id,
      })
    ) {
      return decision;
    }
    // oxlint-disable-next-line no-await-in-loop -- Runs once, for the email that proved the person.
    await upsertLinkedIdentity(app, app.sql, decision.user.id, {
      kind: "user",
      provider: args.provider,
      providerSubjectId: args.account.id,
      ...(args.account.handle ? { handle: args.account.handle } : undefined),
    });
    logInfo("identity.linked_by_verified_email", {
      "app.identity.provider": args.provider,
    });
    return decision;
  }
  return { trusted: false, reason: "no_single_link" };
}

async function findSlackUserByEmail(
  app: Pick<BaseContext, "config" | "sql" | "state"> & SlackWorkspaceContext,
  args: { email: string; teamId: string },
): Promise<LinkedSlackUser | undefined> {
  const find = async () =>
    await findSlackUserByPrimaryEmail(app.sql, {
      normalizedEmail: args.email,
      slackTeamId: args.teamId,
    });
  const known = await find();
  if (known) return known;
  const profile = await app.slackWorkspace.findUserByEmail(args.email);
  const userId = parseSlackUserId(profile?.id);
  if (
    !profile ||
    !userId ||
    profile.team_id !== args.teamId ||
    profile.is_bot ||
    profile.is_deleted ||
    profile.email?.trim().toLowerCase() !== args.email
  ) {
    return undefined;
  }
  await resolveActorIdentityId(
    app,
    app.sql,
    createSlackActor(args.teamId, userId, {
      email: profile.email,
      fullName: profile.real_name,
      userName: profile.name,
    }),
  );
  return await find();
}

async function emailDecision(
  app: Pick<BaseContext, "config" | "sql" | "state"> & SlackWorkspaceContext,
  args: { email: string; teamId: string },
): Promise<Decision> {
  return await linkedMemberDecision(app, {
    email: args.email,
    linked: await findSlackUserByEmail(app, args),
    teamId: args.teamId,
  });
}

export async function isTrustedSlackAuthor(
  app: Pick<BaseContext, "config"> & SlackWorkspaceContext,
  args: {
    isBot: boolean;
    state: StateAdapter;
    teamId: string | undefined;
    user: unknown;
  },
): Promise<boolean> {
  const userId = parseSlackUserId(args.user);
  if (!userId || !args.teamId) return false;
  const { allowedBotUserIds, allowedDomains, allowedEmails } = app.config.trust;
  if (args.isBot) return allowedBotUserIds.includes(userId);
  if (allowedBotUserIds.includes(userId)) return true;
  if (allowedDomains.length === 0 && !allowedEmails) return true;
  return await createCache(args.state, "core").getOrLoad(
    `slack:allowed-domain:${args.teamId}:${userId}`,
    async () => {
      const profile = await app.slackWorkspace.readUser(
        userId,
        AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS),
      );
      const trusted =
        profile.id === userId && !slackProfileRejection(app, profile);
      return {
        value: trusted,
        ttlMs: trusted ? SLACK_TRUSTED_TTL_MS : SLACK_UNTRUSTED_TTL_MS,
      };
    },
  );
}

async function verifiedEmailDecision(
  app: TrustContext,
  value: string,
): Promise<Decision> {
  const email = parseEmail(value)?.email;
  if (!email) return { trusted: false, reason: "invalid_email" };
  const teamId = await app.slackWorkspace.teamId();
  if (!teamId) return { trusted: false, reason: "no_workspace" };
  return await emailDecision(app, { email, teamId });
}

export async function recognizeAccounts(
  app: TrustContext,
  provider: string,
  handles: readonly string[],
): Promise<void> {
  const teamId = await app.slackWorkspace.teamId();
  if (!teamId) return;
  await mapBounded(handles, async (handle) => {
    try {
      const account = await findVerifiedAccount(app, provider, handle);
      if (account) {
        await accountDecision(app, { handle, provider, subjectId: account.id });
      }
    } catch (error) {
      logException(error, "identity.recognize_account.failed", {
        "app.identity.provider": provider,
      });
    }
  });
}

export async function findTrustedUser(
  app: TrustContext,
  author: { provider: string; subjectId: string } | { verifiedEmail: string },
): Promise<
  | { status: "trusted"; user: LinkedSlackUser["user"] }
  | { status: "untrusted"; reason: string }
> {
  let decision: Decision;
  if ("subjectId" in author) {
    decision = await accountDecision(app, author);
  } else {
    decision = await verifiedEmailDecision(app, author.verifiedEmail);
  }
  if (!decision.trusted)
    return { status: "untrusted", reason: decision.reason };
  return decision.user
    ? { status: "trusted", user: decision.user }
    : { status: "untrusted", reason: "no_single_link" };
}

export const SYSTEM_AUTHOR: AuthorTrust = { status: "system" };

export async function resolveEventAuthor(
  app: TrustContext,
  event: Pick<Event, "namespace">,
  author: EventAuthor | undefined,
): Promise<AuthorTrust> {
  if (!author) return SYSTEM_AUTHOR;
  const facts: EventAuthorFacts = {
    ...(author.bot ? { bot: true as const } : undefined),
    handle: author.handle,
    provider: event.namespace,
    ...(author.text?.trim() ? { text: author.text.trim() } : undefined),
  };
  if (author.trusted && !isCoreIdentityProvider(event.namespace)) {
    return { status: "trusted", ...facts };
  }
  const decision: Decision =
    author.subjectId && !author.bot
      ? await accountDecision(app, {
          handle: author.handle,
          provider: event.namespace,
          subjectId: author.subjectId,
        })
      : { trusted: false, reason: "unknown_author" };
  if (!decision.trusted) {
    return { status: "untrusted", reason: decision.reason, ...facts };
  }
  if (!decision.actor) return { status: "trusted", ...facts };
  return {
    status: "trusted",
    actor: decision.actor,
    identityId: await resolveActorIdentityId(app, app.sql, decision.actor),
    ...facts,
  };
}

function safeId(value: string): string {
  return value.replace(/[^A-Za-z0-9._:@/#+[\]-]/g, "_");
}

export function eventAuthorText(
  author: AuthorTrust,
): EventAuthorText | undefined {
  if (author.status === "system" || !author.text) return undefined;
  const actor = author.status === "trusted" ? author.actor : undefined;
  const name =
    actor?.fullName ??
    actor?.userName ??
    `${safeId(author.handle)} on ${safeId(author.provider)}${author.bot ? " (a bot)" : ""}`;
  return {
    text: author.text,
    ...(actor ? { authorId: actor.userId } : undefined),
    authorName: name,
    verified: author.status === "trusted",
  };
}
