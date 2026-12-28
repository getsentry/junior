import type { BaseContext } from "@/base-context";
import type { Destination } from "@sentry/junior-plugin-api";
import { createDurableLocationConfigurationService } from "./sql";
import type { LocationConfigurationService } from "./types";

function channelStateKey(channelId: string): string {
  return `channel-state:${channelId}`;
}

async function getLegacyChannelState(
  app: Pick<BaseContext, "state">,
  channelId: string,
): Promise<Record<string, unknown>> {
  const stateAdapter = app.state;
  await stateAdapter.connect();
  return (
    (await stateAdapter.get<Record<string, unknown>>(
      channelStateKey(channelId),
    )) ?? {}
  );
}

export function getLocationConfigurationService(
  app: Pick<BaseContext, "sql" | "state">,
  destination: Destination,
): LocationConfigurationService {
  if (destination.platform !== "slack") {
    throw new Error("Location configuration requires a Slack Location");
  }
  return createDurableLocationConfigurationService({
    destination,
    db: app.sql.db(),
    loadLegacy: async () =>
      await getLegacyChannelState(app, destination.channelId),
  });
}
