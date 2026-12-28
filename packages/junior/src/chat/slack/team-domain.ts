import type { BaseContext } from "@/base-context";
import {
  readSlackTeamDomains,
  slackTeamDomainKey,
} from "@/chat/identities/slack-team-domain";
import { logWarn } from "@/chat/logging";
import { getSlackClient, withSlackRetries } from "@/chat/slack/client";
import { parseSlackTeamId, type SlackTeamId } from "@/chat/slack-format/ids";
import { parseSlackTeamDomain } from "@/chat/slack-format/location-url";

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const RETRY_INTERVAL_MS = 10 * 60 * 1000;

async function fetchSlackTeamDomain(
  app: Pick<BaseContext, "config">,
  teamId: SlackTeamId,
): Promise<string | undefined> {
  const { team } = await withSlackRetries(
    () => getSlackClient(app).team.info({ team: teamId }),
    3,
    {
      action: "team.info",
      idempotent: true,
      spanAttributes: { "app.slack.team_id": teamId },
    },
  );
  return parseSlackTeamId(team?.id) === teamId
    ? parseSlackTeamDomain(team?.domain)
    : undefined;
}

export async function saveSlackTeamDomain(
  app: Pick<BaseContext, "config" | "state">,
  value: string | undefined,
): Promise<void> {
  const teamId = parseSlackTeamId(value);
  if (!teamId) return;
  const checkedKey = `slack-team-domain-checked:${teamId}`;
  try {
    if (await app.state.get(checkedKey)) return;
    await app.state.set(checkedKey, true, RETRY_INTERVAL_MS);
    const domain = await fetchSlackTeamDomain(app, teamId);
    if (!domain) return;
    await app.state.set(slackTeamDomainKey(teamId), domain);
    await app.state.set(checkedKey, true, CHECK_INTERVAL_MS);
  } catch (error) {
    logWarn("slack.team_domain.save_failed", {
      "app.slack.team_id": teamId,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
  }
}

export async function resolveSlackTeamDomain(
  app: Pick<BaseContext, "config" | "state">,
  teamId: SlackTeamId,
): Promise<string | undefined> {
  const stored = await readSlackTeamDomains(app, [teamId]);
  if (stored.has(teamId)) return stored.get(teamId);
  await saveSlackTeamDomain(app, teamId);
  return (await readSlackTeamDomains(app, [teamId])).get(teamId);
}
