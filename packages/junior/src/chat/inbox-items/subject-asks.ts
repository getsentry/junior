import type {
  PluginInboxSubjectAsk,
  PluginRegistration,
} from "@sentry/junior-plugin-api";
import { inArray, sql, type SQL } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorInboxItems } from "@/db/schema";
import type { InboxItem } from "./store";
import { pluginSubjectKind } from "./subjects";

const item = juniorInboxItems;

// The ask mapping of each plugin kind that registered one, by stored kind.
function askKinds(
  plugins: readonly PluginRegistration[],
): Map<string, PluginInboxSubjectAsk> {
  return new Map(
    plugins.flatMap((plugin) =>
      (plugin.inboxSubjects ?? []).flatMap((subject) =>
        subject.ask
          ? [
              [
                pluginSubjectKind(plugin.manifest.name, subject.kind),
                subject.ask,
              ] as const,
            ]
          : [],
      ),
    ),
  );
}

// SQL: the value that the item's plugin stores for its subject's ask, from
// the plugin's table by its primary key.
function storedAsk(
  kinds: ReadonlyMap<string, PluginInboxSubjectAsk>,
): SQL<string | null> {
  const cases = [...kinds].map(([kind, { column, subjectId, table }]) => {
    const t = sql.identifier(table);
    return sql`when ${kind} then (select ${t}.${sql.identifier(column)}::text from ${t} where ${t}.${sql.identifier(subjectId)} = ${item.subjectId})`;
  });
  return sql<
    string | null
  >`(case ${item.subjectKind} ${sql.join(cases, sql` `)} end)`;
}

/**
 * Read the ask of each open item of a page whose kind registered where its
 * plugin stores it, by item id. One statement covers the page, and a page
 * with no such item reads nothing.
 */
export async function readSubjectAsks(
  db: Pick<JuniorDatabase, "select">,
  plugins: readonly PluginRegistration[],
  items: readonly Pick<InboxItem, "id" | "status" | "subject">[],
): Promise<Map<string, string>> {
  const kinds = askKinds(plugins);
  const ids = items
    .filter((entry) => entry.status === "open" && kinds.has(entry.subject.kind))
    .map((entry) => entry.id);
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: item.id, kind: item.subjectKind, value: storedAsk(kinds) })
    .from(item)
    .where(inArray(item.id, ids));
  return new Map(
    rows.flatMap(({ id, kind, value }) => {
      const ask = kinds.get(kind);
      const label =
        (value !== null && ask && Object.hasOwn(ask.labels, value)
          ? ask.labels[value]
          : undefined) ?? ask?.defaultLabel;
      return label ? [[id, label] as const] : [];
    }),
  );
}
