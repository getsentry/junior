import type { Destination } from "@sentry/junior-plugin-api";
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { logWarn, setSpanAttributes } from "@/chat/logging";
import {
  juniorThreads,
  juniorDestinations,
  juniorLocationConfigurations,
  juniorSpaceConfigurations,
} from "@/db/schema";

export const compat__TURN_ENGINE_KEY = "turn.engine";

export const compat__turnEngineSchema = z.enum(["main", "core"]);

export type TurnEngine = z.output<typeof compat__turnEngineSchema>;

type TurnEngineSource = "space" | "channel" | "default" | "env";

const engineRoot = alias(juniorThreads, "turn_engine_root");

export async function compat__engineFor(
  app: Pick<AppContext, "config" | "sql">,
  conversationId: string,
  options: { destination?: Destination | undefined } = {},
): Promise<TurnEngine> {
  const [row] = await app.sql
    .db()
    .select({
      space: juniorSpaceConfigurations.value,
      channel: juniorLocationConfigurations.value,
      destinationId: engineRoot.destinationId,
    })
    .from(juniorThreads)
    .innerJoin(
      engineRoot,
      eq(
        engineRoot.conversationId,
        sql`coalesce(${juniorThreads.rootConversationId}, ${juniorThreads.conversationId})`,
      ),
    )
    .leftJoin(
      juniorSpaceConfigurations,
      and(
        eq(juniorSpaceConfigurations.spaceId, engineRoot.spaceId),
        eq(juniorSpaceConfigurations.key, compat__TURN_ENGINE_KEY),
      ),
    )
    .leftJoin(
      juniorLocationConfigurations,
      and(
        eq(juniorLocationConfigurations.locationId, engineRoot.destinationId),
        eq(juniorLocationConfigurations.key, compat__TURN_ENGINE_KEY),
      ),
    )
    .where(eq(juniorThreads.conversationId, conversationId))
    .limit(1);
  const channel =
    row?.destinationId || options.destination?.platform !== "slack"
      ? row?.channel
      : await readChannelValue(app, options.destination);
  const layers: [TurnEngineSource, unknown][] = [
    ["space", row?.space && JSON.parse(row.space)],
    ["channel", channel && JSON.parse(channel)],
    ["default", app.config.configDefaults[compat__TURN_ENGINE_KEY]],
  ];
  let resolved: { engine: TurnEngine; source: TurnEngineSource } = {
    engine: app.config.turnEngine,
    source: "env",
  };
  for (const [source, value] of layers) {
    if (value === undefined || value === null) continue;
    const parsed = compat__turnEngineSchema.safeParse(value);
    if (parsed.success) {
      resolved = { engine: parsed.data, source };
      break;
    }
    logWarn("turn.engine.config_invalid", {
      "app.turn.engine_source": source,
      "gen_ai.conversation.id": conversationId,
    });
  }
  setSpanAttributes({
    "app.turn.engine": resolved.engine,
    "app.turn.engine_source": resolved.source,
  });
  return resolved.engine;
}

async function readChannelValue(
  app: Pick<AppContext, "sql">,
  destination: Extract<Destination, { platform: "slack" }>,
): Promise<string | undefined> {
  const [row] = await app.sql
    .db()
    .select({ value: juniorLocationConfigurations.value })
    .from(juniorDestinations)
    .innerJoin(
      juniorLocationConfigurations,
      and(
        eq(juniorLocationConfigurations.locationId, juniorDestinations.id),
        eq(juniorLocationConfigurations.key, compat__TURN_ENGINE_KEY),
      ),
    )
    .where(
      and(
        eq(juniorDestinations.provider, "slack"),
        eq(juniorDestinations.providerTenantId, destination.teamId),
        eq(juniorDestinations.providerDestinationId, destination.channelId),
      ),
    )
    .limit(1);
  return row?.value;
}
