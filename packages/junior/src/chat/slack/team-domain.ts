import type { AppContext } from "@/app/context-types";
import { getSlackClient, withSlackRetries } from "@/chat/slack/client";
import { parseSlackTeamId, type SlackTeamId } from "@/chat/slack/ids";
import { parseSlackTeamDomain } from "@/chat/slack/location-url";

const TEAM_DOMAIN_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const TEAM_DOMAIN_NEGATIVE_CACHE_TTL_MS = 60 * 1000;

// The process cache saves a state read on a warm instance. The state entry
// lets a new instance skip `team.info`. Only found domains are shared, so a
// transient Slack failure stays local to one instance.
function sharedTeamDomainKey(teamId: SlackTeamId): string {
  return `slack-team-domain:${teamId}`;
}

type TeamDomainCacheEntry =
  | { kind: "hit"; domain: string; expiresAt: number }
  | { kind: "miss"; expiresAt: number };

/** Slack workspace domains that an app looked up, by team id. */
export interface SlackTeamDomainCache {
  entries: Map<string, TeamDomainCacheEntry>;
  inflight: Map<string, Promise<string | undefined>>;
}

function readTeamDomainCache(
  app: Pick<AppContext, "slackTeamDomains">,
  teamId: SlackTeamId,
): string | null | undefined {
  const { entries } = app.slackTeamDomains;
  const hit = entries.get(teamId);
  if (!hit) return undefined;
  if (hit.expiresAt < Date.now()) {
    entries.delete(teamId);
    return undefined;
  }
  return hit.kind === "hit" ? hit.domain : null;
}

function writeTeamDomainCache(
  app: Pick<AppContext, "slackTeamDomains">,
  teamId: SlackTeamId,
  domain: string | undefined,
): void {
  const { entries } = app.slackTeamDomains;
  if (domain) {
    entries.set(teamId, {
      kind: "hit",
      domain,
      expiresAt: Date.now() + TEAM_DOMAIN_CACHE_TTL_MS,
    });
    return;
  }
  entries.set(teamId, {
    kind: "miss",
    expiresAt: Date.now() + TEAM_DOMAIN_NEGATIVE_CACHE_TTL_MS,
  });
}

async function fetchSlackTeamDomain(
  app: Pick<AppContext, "config" | "slackTeamDomains">,
  teamId: SlackTeamId,
): Promise<string | undefined> {
  try {
    const response = await withSlackRetries(
      () => getSlackClient(app).team.info({ team: teamId }),
      3,
      {
        action: "team.info",
        idempotent: true,
        spanAttributes: {
          "app.slack.team_id": teamId,
        },
      },
    );
    const responseTeamId = parseSlackTeamId(response.team?.id);
    const domain = parseSlackTeamDomain(response.team?.domain);
    if (!domain || !responseTeamId || responseTeamId !== teamId) {
      writeTeamDomainCache(app, teamId, undefined);
      return undefined;
    }
    writeTeamDomainCache(app, teamId, domain);
    return domain;
  } catch {
    writeTeamDomainCache(app, teamId, undefined);
    return undefined;
  }
}

async function loadSlackTeamDomain(
  app: Pick<AppContext, "config" | "slackTeamDomains" | "state">,
  teamId: SlackTeamId,
): Promise<string | undefined> {
  const state = app.state;
  const key = sharedTeamDomainKey(teamId);
  const shared = parseSlackTeamDomain(await state.get(key));
  if (shared) {
    writeTeamDomainCache(app, teamId, shared);
    return shared;
  }
  const domain = await fetchSlackTeamDomain(app, teamId);
  if (domain) {
    await state.set(key, domain, TEAM_DOMAIN_CACHE_TTL_MS);
  }
  return domain;
}

/** Resolve a workspace subdomain via `team.info`, cached by team id. */
export async function resolveSlackTeamDomain(
  app: Pick<AppContext, "config" | "slackTeamDomains" | "state">,
  teamId: string,
): Promise<string | undefined> {
  const parsedTeamId = parseSlackTeamId(teamId);
  if (!parsedTeamId) return undefined;

  const cached = readTeamDomainCache(app, parsedTeamId);
  if (cached !== undefined) {
    return cached ?? undefined;
  }

  const { inflight } = app.slackTeamDomains;
  const pending = inflight.get(parsedTeamId);
  if (pending) return pending;

  const lookup = loadSlackTeamDomain(app, parsedTeamId).finally(() => {
    inflight.delete(parsedTeamId);
  });
  inflight.set(parsedTeamId, lookup);
  return lookup;
}

/** Resolve workspace subdomains for the distinct team ids in one API response. */
export async function resolveSlackTeamDomains(
  app: Pick<AppContext, "config" | "slackTeamDomains" | "state">,
  teamIds: Iterable<string>,
): Promise<ReadonlyMap<string, string>> {
  const uniqueTeamIds = [
    ...new Set(
      [...teamIds]
        .map((teamId) => parseSlackTeamId(teamId))
        .filter((teamId): teamId is SlackTeamId => teamId !== undefined),
    ),
  ];
  const resolved = await Promise.all(
    // oxlint-disable-next-line junior/bounded-fan-out -- One lookup per Slack workspace.
    uniqueTeamIds.map(async (teamId) => {
      const domain = await resolveSlackTeamDomain(app, teamId);
      return domain ? ([teamId, domain] as const) : undefined;
    }),
  );
  return new Map(
    resolved.filter(
      (entry): entry is readonly [SlackTeamId, string] => entry !== undefined,
    ),
  );
}
