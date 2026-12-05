/**
 * The web links of Inbox item subjects. A question has none: its related
 * links show on its card, but they do not decide it. A subject whose id
 * is a web URL is its own link. A plugin kind that names a code change (`codeChange`) has
 * the code change's provider id, so its link comes from the code change
 * records, which follow a renamed or moved repository. The item stores no
 * link.
 */
import type { AppContext } from "@/app/context-types";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { and, eq, inArray } from "drizzle-orm";
import { codeChangeUrl } from "@/chat/code/links";
import type { JuniorDatabase } from "@/db/db";
import { juniorCodeChanges, juniorCodeRepositories } from "@/db/schema";
import {
  pluginSubjectKind,
  subjectKindPlugin,
  subjectLink,
  type InboxItemLinkSource,
  type InboxItemSubject,
} from "./subjects";

/** The key of one subject in a map. */
export function subjectKey(subject: InboxItemSubject): string {
  return `${subject.kind}\n${subject.id}`;
}

/**
 * The core record that the ids of a registered subject kind name: a code
 * change (`codeChange`) or a Ticket (`ticket`).
 */
export type SubjectRecord = "codeChange" | "ticket";

/**
 * Return the provider of a subject kind whose id is the provider id of a
 * core record: the plugin that registered the kind with that flag.
 */
export function subjectRecordProvider(
  kind: string,
  plugins: readonly PluginRegistration[],
  record: SubjectRecord,
): string | undefined {
  const plugin = subjectKindPlugin(kind);
  if (!plugin) return undefined;
  const own = kind.slice(plugin.length + 1);
  const registered = plugins
    .find((registration) => registration.manifest.name === plugin)
    ?.inboxSubjects?.find((subject) => subject.kind === own);
  return registered?.[record] ? plugin : undefined;
}

/**
 * Return the subject kinds whose ids are provider ids of a core record,
 * such as `github:pull_request` for `codeChange`. `provider` keeps one
 * plugin's kinds.
 */
export function subjectRecordKinds(
  plugins: readonly PluginRegistration[],
  record: SubjectRecord,
  provider?: string,
): string[] {
  return plugins.flatMap((plugin) =>
    provider === undefined || plugin.manifest.name === provider
      ? (plugin.inboxSubjects ?? []).flatMap((subject) =>
          subject[record]
            ? [pluginSubjectKind(plugin.manifest.name, subject.kind)]
            : [],
        )
      : [],
  );
}

/**
 * Read the link of each item's subject that has one, by `subjectKey`. One
 * query reads the code changes of every code change kind.
 */
export async function readSubjectLinks(
  app: Pick<AppContext, "plugins">,
  db: JuniorDatabase,
  items: readonly InboxItemLinkSource[],
): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  const changes: Array<{ provider: string; subject: InboxItemSubject }> = [];
  for (const item of items) {
    const { subject } = item;
    const provider = subjectRecordProvider(
      subject.kind,
      app.plugins,
      "codeChange",
    );
    if (provider) {
      changes.push({ provider, subject });
      continue;
    }
    const url = subjectLink(subject);
    if (url) links.set(subjectKey(subject), url);
  }
  if (changes.length === 0) return links;
  const rows = await db
    .select({
      number: juniorCodeChanges.number,
      provider: juniorCodeChanges.provider,
      providerId: juniorCodeChanges.providerId,
      repository: juniorCodeRepositories.name,
    })
    .from(juniorCodeChanges)
    .innerJoin(
      juniorCodeRepositories,
      eq(juniorCodeRepositories.id, juniorCodeChanges.repositoryId),
    )
    .where(
      and(
        inArray(juniorCodeChanges.provider, [
          ...new Set(changes.map((change) => change.provider)),
        ]),
        inArray(juniorCodeChanges.providerId, [
          ...new Set(changes.map((change) => change.subject.id)),
        ]),
      ),
    );
  const urls = new Map(
    rows.flatMap((row) => {
      const url = codeChangeUrl(app, row);
      return url ? [[`${row.provider}\n${row.providerId}`, url] as const] : [];
    }),
  );
  for (const { provider, subject } of changes) {
    // A legacy item whose code change Junior could not find kept its URL.
    const url = urls.get(`${provider}\n${subject.id}`) ?? subjectLink(subject);
    if (url) links.set(subjectKey(subject), url);
  }
  return links;
}
