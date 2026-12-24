import type { PluginsContext } from "@/chat/plugins/context";
import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { and, eq, inArray } from "drizzle-orm";
import { codeChangeUrl } from "@/chat/plugins/code-links";
import type { JuniorDatabase } from "@/db/db";
import { juniorCodeChanges, juniorCodeRepositories } from "@/db/schema";
import {
  pluginSubjectKind,
  subjectKindPlugin,
  type InboxItemSubject,
} from "@/db/subject";

export interface InboxItemLinkSource {
  subject: InboxItemSubject;
}

export function webLink(value: string): string | undefined {
  const url = URL.parse(value);
  return url?.protocol === "https:" || url?.protocol === "http:"
    ? value
    : undefined;
}

function subjectLink(subject: InboxItemSubject): string | undefined {
  return webLink(subject.id);
}

export function subjectKey(subject: InboxItemSubject): string {
  return `${subject.kind}\n${subject.id}`;
}

export function codeChangeSubjectProvider(
  kind: string,
  plugins: readonly PluginRegistration[],
): string | undefined {
  const plugin = subjectKindPlugin(kind);
  if (!plugin) return undefined;
  const own = kind.slice(plugin.length + 1);
  const registered = plugins
    .find((registration) => registration.manifest.name === plugin)
    ?.inboxSubjects?.find((subject) => subject.kind === own);
  return registered?.codeChange ? plugin : undefined;
}

export function codeChangeSubjectKinds(
  plugins: readonly PluginRegistration[],
): string[] {
  return plugins.flatMap((plugin) =>
    (plugin.inboxSubjects ?? []).flatMap((subject) =>
      subject.codeChange
        ? [pluginSubjectKind(plugin.manifest.name, subject.kind)]
        : [],
    ),
  );
}

export async function readSubjectLinks(
  app: Pick<PluginsContext, "plugins">,
  db: JuniorDatabase,
  items: readonly InboxItemLinkSource[],
): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  const changes: Array<{ provider: string; subject: InboxItemSubject }> = [];
  for (const item of items) {
    const { subject } = item;
    const provider = codeChangeSubjectProvider(subject.kind, app.plugins);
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
    const url = urls.get(`${provider}\n${subject.id}`) ?? subjectLink(subject);
    if (url) links.set(subjectKey(subject), url);
  }
  return links;
}
