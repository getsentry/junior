import type { BaseContext } from "@/base-context";
import { parseSlackTeamId } from "@/chat/slack-format/ids";
import { parseSlackTeamDomain } from "@/chat/slack-format/location-url";
import { mapBounded } from "@/fan-out";

export function slackTeamDomainKey(teamId: string): string {
  return `slack-team-domain:${teamId}`;
}

export async function readSlackTeamDomains(
  app: Pick<BaseContext, "state">,
  teamIds: Iterable<string>,
): Promise<ReadonlyMap<string, string>> {
  const uniqueTeamIds = [
    ...new Set(
      [...teamIds].flatMap((teamId) => parseSlackTeamId(teamId) ?? []),
    ),
  ];
  const domains = await mapBounded(uniqueTeamIds, async (teamId) => {
    const domain = parseSlackTeamDomain(
      await app.state.get(slackTeamDomainKey(teamId)),
    );
    return domain ? [[teamId, domain] as const] : [];
  });
  return new Map(domains.flat());
}
