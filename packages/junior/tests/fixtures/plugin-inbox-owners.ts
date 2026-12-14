import { type AppContext } from "@/app/context";
import { sql } from "drizzle-orm";
import type {
  PluginInboxItems,
  PluginInboxSubjectOwner,
} from "@sentry/junior-plugin-api";
import { githubPlugin } from "@sentry/junior-github";
import { createPluginInboxItems } from "@/inbox/plugin";
import { buildInboxItemHeads } from "@/inbox/subject-heads";

export const TEST_PLUGIN_INBOX_OWNER: PluginInboxSubjectOwner = {
  threadId: "conversation_id",
  subjectId: "subject_id",
  table: "test_plugin_inbox_owners",
};

export async function ownTestPluginSubject(
  app: AppContext,
  subjectId: string,
  conversationId: string,
): Promise<void> {
  await app.sql
    .db()
    .execute(
      sql`insert into test_plugin_inbox_owners (subject_id, conversation_id) values (${subjectId}, ${conversationId}) on conflict (subject_id) do update set conversation_id = excluded.conversation_id`,
    );
}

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
