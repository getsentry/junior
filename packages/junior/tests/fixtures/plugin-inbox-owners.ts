import { type AppContext } from "@/app/context";
import { sql } from "drizzle-orm";
import type {
  PluginInboxItems,
  PluginInboxSubjectOwner,
} from "@sentry/junior-plugin-api";
import { githubPlugin } from "@sentry/junior-github";
import { createPluginInboxItems } from "@/chat/inbox-items/plugin";
import { buildInboxItemHeads } from "@/chat/inbox-items/subject-heads";

/**
 * The owner table of test plugins' items. A real plugin maps a subject id
 * to its Conversation in its own table, such as GitHub's opener rows.
 */
export const TEST_PLUGIN_INBOX_OWNER: PluginInboxSubjectOwner = {
  conversationId: "conversation_id",
  subjectId: "subject_id",
  table: "test_plugin_inbox_owners",
};

/** Map one test plugin subject id to the Conversation that owns its item. */
export async function ownTestPluginSubject(
  app: AppContext,
  subjectId: string,
  conversationId: string,
): Promise<void> {
  // The test template has the table (`postgres/global-setup.ts`).
  await app.sql
    .db()
    .execute(
      sql`insert into test_plugin_inbox_owners (subject_id, conversation_id) values (${subjectId}, ${conversationId}) on conflict (subject_id) do update set conversation_id = excluded.conversation_id`,
    );
}

/**
 * Build the Inbox item heads from the test's plugins, as `junior upgrade`
 * does, so their items have names. GitHub's kinds stay, because other
 * tests in the worker read them; a test kind of the same name wins.
 */
async function buildTestInboxItemHeads(app: AppContext): Promise<void> {
  const own = new Set(
    app.plugins.flatMap((plugin) =>
      (plugin.inboxSubjects ?? []).map(
        (kind) => `${plugin.manifest.name}:${kind.kind}`,
      ),
    ),
  );
  const github = githubPlugin();
  await buildInboxItemHeads(app.sql, [
    {
      ...github,
      inboxSubjects: (github.inboxSubjects ?? []).filter(
        (kind) => !own.has(`github:${kind.kind}`),
      ),
    },
    ...app.plugins,
  ]);
}

/**
 * Plugin Inbox items of a test plugin, as `createPluginInboxItems` makes
 * them. Each upsert first maps its subject to the Conversation, as a
 * plugin records the owner before it adds the item.
 */
export function ownedPluginInboxItems(
  app: AppContext,
  args: Parameters<typeof createPluginInboxItems>[1],
): PluginInboxItems {
  const items = createPluginInboxItems(app, args);
  return {
    ...items,
    async upsert(notice) {
      await buildTestInboxItemHeads(app);
      await ownTestPluginSubject(app, notice.subject.id, args.conversationId);
      await items.upsert(notice);
    },
  };
}
