import type { AppContext } from "@/app/context-types";
import type {
  PluginConversationEventReader,
  PluginConversationEventRecord,
  PluginRegistration,
  PluginTurnEventReader,
} from "@sentry/junior-plugin-api";
import { and, asc, desc, eq, sql, type SQL } from "drizzle-orm";
import { readThreadAccessFromSql } from "@/threads/access";
import { juniorThreadEvents } from "@/db/schema";

function registeredEventName(
  plugin: PluginRegistration,
  eventName: string,
): string {
  if (
    !plugin.conversationEvents?.some(
      (definition) => definition.eventName === eventName,
    )
  ) {
    throw new TypeError(
      `Plugin "${plugin.manifest.name}" did not register event "${eventName}"`,
    );
  }
  return eventName;
}

/** Create Conversation event reads bound to one plugin namespace. */
export function createPluginThreadEventReader(
  app: Pick<AppContext, "sql">,
  plugin: PluginRegistration,
): PluginConversationEventReader {
  return {
    async list(input) {
      const eventName = registeredEventName(plugin, input.eventName);
      const db = app.sql.db();
      const access = (
        await readThreadAccessFromSql(db, [input.conversationId], input.viewer)
      ).get(input.conversationId);
      if (!access?.canViewPrivateContent) return undefined;

      return await listPluginEvents(app, {
        filters: [eq(juniorThreadEvents.conversationId, input.conversationId)],
        newestFirst: true,
        plugin,
        eventName,
      });
    },
  };
}

/**
 * Create event reads bound to one plugin namespace and one Turn. A plugin
 * task reads what the plugin emitted earlier in the Turn that it processes.
 */
export function createPluginTurnEventReader(
  app: Pick<AppContext, "sql">,
  args: {
    conversationId: string;
    plugin: PluginRegistration;
    turnId: string;
  },
): PluginTurnEventReader {
  return {
    async list(input) {
      return await listPluginEvents(app, {
        eventName: registeredEventName(args.plugin, input.eventName),
        filters: [
          eq(juniorThreadEvents.conversationId, args.conversationId),
          sql`${juniorThreadEvents.payload}->>'turnId' = ${args.turnId}`,
        ],
        newestFirst: false,
        plugin: args.plugin,
      });
    },
  };
}

async function listPluginEvents(
  app: Pick<AppContext, "sql">,
  args: {
    eventName: string;
    filters: SQL[];
    newestFirst: boolean;
    plugin: PluginRegistration;
  },
): Promise<PluginConversationEventRecord[]> {
  const rows = await app.sql
    .db()
    .select({
      content: sql<
        Record<string, unknown>
      >`${juniorThreadEvents.payload}->'content'`,
      createdAt: juniorThreadEvents.createdAt,
      seq: juniorThreadEvents.seq,
      turnId: sql<string | null>`${juniorThreadEvents.payload}->>'turnId'`,
      version: sql<number>`(${juniorThreadEvents.payload}->>'version')::integer`,
    })
    .from(juniorThreadEvents)
    .where(
      and(
        ...args.filters,
        eq(juniorThreadEvents.type, "structured_event"),
        sql`${juniorThreadEvents.payload}->>'namespace' = ${args.plugin.manifest.name}`,
        sql`${juniorThreadEvents.payload}->>'name' = ${args.eventName}`,
      ),
    )
    .orderBy(
      args.newestFirst
        ? desc(juniorThreadEvents.seq)
        : asc(juniorThreadEvents.seq),
    );
  return rows.map((row) => ({
    content: row.content,
    createdAt: row.createdAt.toISOString(),
    seq: row.seq,
    ...(row.turnId ? { turnId: row.turnId } : undefined),
    version: row.version,
  }));
}
