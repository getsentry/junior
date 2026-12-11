// Compat: delete with main's mailbox. A Space or a Slack channel can run on
// the other Turn engine than the install, through `turn.engine`. Each input
// reads it again, and the exclusivity check hands the Conversation to the
// new engine as the old engine's Turns end (`compat__whileCoreIdle`,
// `compat__holdWhileMainRuns`).
import type { Destination } from "@sentry/junior-plugin-api";
import { and, eq, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { logWarn, setSpanAttributes } from "@/chat/logging";
import {
  juniorConversations,
  juniorDestinations,
  juniorLocationConfigurations,
  juniorSpaceConfigurations,
} from "@/db/schema";

/** The configuration key that picks the Turn engine of a Space or channel. */
export const compat__TURN_ENGINE_KEY = "turn.engine";

/** The values that `turn.engine` takes. */
export const compat__turnEngineSchema = z.enum(["main", "core"]);

export type TurnEngine = z.output<typeof compat__turnEngineSchema>;

// The layer that set the engine: the first that applies.
type TurnEngineSource = "space" | "channel" | "default" | "env";

const engineRoot = alias(juniorConversations, "turn_engine_root");

/**
 * The Turn engine of a Conversation's next input, from the first layer that
 * sets `turn.engine`: the root's Space, the root's Slack channel, the
 * install defaults, then `JUNIOR_TURN_ENGINE`. Every child follows its root.
 * `destination` names the channel of a root that stores none yet.
 */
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
    .from(juniorConversations)
    .innerJoin(
      engineRoot,
      // An older root has no root id, so it matches by its own id.
      eq(
        engineRoot.conversationId,
        sql`coalesce(${juniorConversations.rootConversationId}, ${juniorConversations.conversationId})`,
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
    .where(eq(juniorConversations.conversationId, conversationId))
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
