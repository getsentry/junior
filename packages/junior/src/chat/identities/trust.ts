import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import * as z from "zod";
import {
  CACHE_LOAD_TIMEOUT_MS,
  type Event,
  type SlackActor,
} from "@sentry/junior-plugin-api";
import type { TagAuthor } from "@/chat/input-tags";
import { resolveBotSlackTeamId } from "@/chat/events/workspace";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { isNativeIdentityProvider } from "@/chat/identities/identity";
import {
  findLinkedSlackUser,
  findSlackUserByPrimaryEmail,
  type LinkedSlackUser,
} from "@/chat/identities/sql";
import { logException, logWarn } from "@/chat/logging";
import { parseSlackUserId, type SlackUserId } from "@/chat/slack/ids";
import {
  lookupActiveSlackWorkspaceMember,
  lookupSlackUserProfile,
  type SlackUserProfile,
} from "@/chat/slack/users";
import { createCache } from "@/chat/state/cache";
import { findDirectoryGroupMembership } from "@/directory-groups/sql";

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

export async function isInAllowedGroups(
  app: Pick<AppContext, "config" | "sql">,
  value: string | undefined,
): Promise<boolean> {
  const groups = app.config.trust.allowedGroups;
  if (groups.length === 0) return true;
  const email = parseEmail(value)?.email;
  if (!email) {
    logWarn("trust.allowed_group.rejected", { "app.reason": "missing_email" });
    return false;
  }
  const membership = await findDirectoryGroupMembership(app.sql.db(), {
    email,
    groups,
    nowMs: Date.now(),
  });
  if (membership === "member") return true;
  logWarn("trust.allowed_group.rejected", { "app.reason": membership });
  return false;
}

type UntrustedReason =
  | "check_failed"
  | "core_provider"
  | "domain_not_allowed"
  | "email_changed"
  | "group_not_allowed"
  | "inactive_member"
  | "invalid_email"
  | "no_single_link"
  | "no_workspace"
  | "unknown_author";

type Decision =
  | { trusted: true; actor?: SlackActor; user?: LinkedSlackUser["user"] }
  | { trusted: false; reason: UntrustedReason };

function isCoreIdentityProvider(provider: string): boolean {
  return provider === "junior" || isNativeIdentityProvider(provider);
}

function isSlackProfileDomainAllowed(
  app: Pick<AppContext, "config">,
  profile: { email?: string },
): boolean {
  const email = profile.email?.trim();
  const separator = email?.lastIndexOf("@") ?? -1;
  const allowed = isAllowedDomain(
    separator > 0 ? email?.slice(separator + 1) : undefined,
    {
      allowedDomains: app.config.trust.allowedDomains,
      ifNoDomains: "allow",
    },
  );
  if (!allowed) {
    logWarn("slack.allowed_domain.rejected", {
      "app.reason": email ? "domain_not_allowed" : "missing_email",
    });
  }
  return allowed;
}

async function slackProfileDecision(
  app: Pick<AppContext, "config" | "sql">,
  profile: { email?: string },
): Promise<"allowed" | "domain_not_allowed" | "group_not_allowed"> {
  if (!isSlackProfileDomainAllowed(app, profile)) return "domain_not_allowed";
  return (await isInAllowedGroups(app, profile.email))
    ? "allowed"
    : "group_not_allowed";
}

const SLACK_TRUSTED_TTL_MS = 5 * 60 * 1000;
const SLACK_UNTRUSTED_TTL_MS = 30 * 1000;

type ActiveMember = Pick<SlackUserProfile, "email" | "name" | "real_name">;

async function readActiveMember(
  app: Pick<AppContext, "config" | "state">,
  userId: SlackUserId,
  teamId: string,
): Promise<ActiveMember | null> {
  return await createCache(app.state, "core").getOrLoad(
    `slack:active-member:${teamId}:${userId}`,
    async () => {
      const member = await lookupActiveSlackWorkspaceMember(
        app,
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
  app: Pick<AppContext, "config" | "sql" | "state">,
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
  const profile = await slackProfileDecision(app, member);
  if (profile !== "allowed") return { trusted: false, reason: profile };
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

async function accountDecision(
  app: Pick<AppContext, "config" | "slackBotTeamIds" | "sql" | "state">,
  args: {
    listed: boolean;
    provider: string;
    subjectId?: string;
  },
): Promise<Decision> {
  if (isCoreIdentityProvider(args.provider)) {
    return { trusted: false, reason: "core_provider" };
  }
  if (args.listed) return { trusted: true };
  if (!args.subjectId) return { trusted: false, reason: "unknown_author" };
  const teamId = await resolveBotSlackTeamId(app);
  if (!teamId) return { trusted: false, reason: "no_workspace" };
  return await linkedMemberDecision(app, {
    linked: await findLinkedSlackUser(app.sql, {
      provider: args.provider,
      providerSubjectId: args.subjectId,
      slackTeamId: teamId,
    }),
    teamId,
  });
}

export async function isTrustedSlackAuthor(
  app: Pick<AppContext, "config" | "sql">,
  args: {
    isBot: boolean;
    state: StateAdapter;
    teamId: string | undefined;
    user: unknown;
  },
): Promise<boolean> {
  const userId = parseSlackUserId(args.user);
  if (!userId || !args.teamId) return false;
  const { allowedBotUserIds, allowedDomains, allowedGroups } = app.config.trust;
  if (args.isBot) return allowedBotUserIds.includes(userId);
  if (
    allowedBotUserIds.includes(userId) ||
    (allowedDomains.length === 0 && allowedGroups.length === 0)
  ) {
    return true;
  }
  return await createCache(args.state, "core").getOrLoad(
    `slack:allowed-author:${args.teamId}:${userId}`,
    async () => {
      const profile = await lookupSlackUserProfile(
        app,
        userId,
        AbortSignal.timeout(CACHE_LOAD_TIMEOUT_MS),
      );
      const trusted =
        profile.id === userId &&
        (await slackProfileDecision(app, profile)) === "allowed";
      return {
        value: trusted,
        ttlMs: trusted ? SLACK_TRUSTED_TTL_MS : SLACK_UNTRUSTED_TTL_MS,
      };
    },
  );
}

async function verifiedEmailDecision(
  app: Pick<AppContext, "config" | "slackBotTeamIds" | "sql" | "state">,
  value: string,
): Promise<Decision> {
  const email = parseEmail(value)?.email;
  if (!email) return { trusted: false, reason: "invalid_email" };
  const teamId = await resolveBotSlackTeamId(app);
  if (!teamId) return { trusted: false, reason: "no_workspace" };
  return await linkedMemberDecision(app, {
    email,
    linked: await findSlackUserByPrimaryEmail(app.sql, {
      normalizedEmail: email,
      slackTeamId: teamId,
    }),
    teamId,
  });
}

export async function findTrustedUser(
  app: Pick<AppContext, "config" | "slackBotTeamIds" | "sql" | "state">,
  author: { provider: string; subjectId: string } | { verifiedEmail: string },
): Promise<
  | { status: "trusted"; user: LinkedSlackUser["user"] }
  | { status: "untrusted"; reason: string }
> {
  let decision: Decision;
  if ("subjectId" in author) {
    decision = await accountDecision(app, { ...author, listed: false });
  } else {
    decision = await verifiedEmailDecision(app, author.verifiedEmail);
  }
  if (!decision.trusted)
    return { status: "untrusted", reason: decision.reason };
  return decision.user
    ? { status: "trusted", user: decision.user }
    : { status: "untrusted", reason: "no_single_link" };
}

interface EventAuthorFacts {
  bot?: true;
  handle: string;
  provider: string;
  text?: string;
}

export type AuthorTrust =
  | { status: "system" }
  | (EventAuthorFacts & {
      status: "trusted";
      actor?: SlackActor;
      identityId?: string;
    })
  | (EventAuthorFacts & { status: "untrusted"; reason: UntrustedReason });

export async function resolveEventAuthor(
  app: Pick<AppContext, "config" | "slackBotTeamIds" | "sql" | "state">,
  event: Event,
): Promise<AuthorTrust> {
  const author = event.author;
  if (!author) return { status: "system" };
  const facts: EventAuthorFacts = {
    ...(author.bot ? { bot: true as const } : undefined),
    handle: author.handle,
    provider: event.namespace,
    ...(author.text?.trim() ? { text: author.text.trim() } : undefined),
  };
  try {
    const decision = await accountDecision(app, {
      listed: author.trusted === true,
      provider: event.namespace,
      ...(author.subjectId ? { subjectId: author.subjectId } : undefined),
    });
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
  } catch (error) {
    logException(error, "event.author.trust_check_failed", {
      "app.event.event_type": event.eventType,
      "app.event.namespace": event.namespace,
    });
    return { status: "untrusted", reason: "check_failed", ...facts };
  }
}

function safeId(value: string): string {
  return value.replace(/[^A-Za-z0-9._:@/#+[\]-]/g, "_");
}

export interface EventAuthorText extends TagAuthor {
  text: string;
  verified: boolean;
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
