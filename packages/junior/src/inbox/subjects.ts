import type {
  PluginInboxKindAction,
  PluginInboxSubjectKind,
  PluginRegistration,
} from "@sentry/junior-plugin-api";

export interface InboxItemSubject {
  id: string;
  kind: string;
}

export const INBOX_SUBJECT_KINDS = {
  automation: "automation",
  question: "question",
  reply: "reply",
  todo: "todo",
} as const;

export function pluginSubjectKind(plugin: string, kind: string): string {
  return `${plugin}:${kind}`;
}

export function subjectKindPlugin(kind: string): string | undefined {
  const split = kind.indexOf(":");
  return split > 0 ? kind.slice(0, split) : undefined;
}

export interface InboxItemLinkSource {
  subject: InboxItemSubject;
}

export function questionLinks(item: {
  request?: { related?: ReadonlyArray<{ url?: string }> } | null | undefined;
  subject: InboxItemSubject;
}): string[] {
  if (item.subject.kind !== INBOX_SUBJECT_KINDS.question) return [];
  const links = (item.request?.related ?? []).flatMap((entry) => {
    const url = entry.url ? webLink(entry.url) : undefined;
    return url ? [url] : [];
  });
  return [...new Set(links)];
}

function webLink(value: string): string | undefined {
  const url = URL.parse(value);
  return url?.protocol === "https:" || url?.protocol === "http:"
    ? value
    : undefined;
}

export function subjectLink(subject: InboxItemSubject): string | undefined {
  return webLink(subject.id);
}

function registeredSubjectKind(
  kind: string,
  plugins: readonly PluginRegistration[],
): PluginInboxSubjectKind | undefined {
  const plugin = subjectKindPlugin(kind);
  if (!plugin) return undefined;
  const own = kind.slice(plugin.length + 1);
  return plugins
    .find((registration) => registration.manifest.name === plugin)
    ?.inboxSubjects?.find((subject) => subject.kind === own);
}

export function subjectKindLabel(
  kind: string,
  plugins: readonly PluginRegistration[],
): string | undefined {
  return registeredSubjectKind(kind, plugins)?.label;
}

export function subjectKindActions(
  kind: string,
  plugins: readonly PluginRegistration[],
): readonly PluginInboxKindAction[] {
  return registeredSubjectKind(kind, plugins)?.actions ?? [];
}

export function subjectKindActionLabel(
  kind: string,
  plugins: readonly PluginRegistration[],
  id: string | undefined,
): string | undefined {
  return subjectKindActions(kind, plugins).find((action) => action.id === id)
    ?.label;
}

export function subjectTodo(
  subject: InboxItemSubject,
): { conversationId: string; id: number } | undefined {
  if (subject.kind !== INBOX_SUBJECT_KINDS.todo) return undefined;
  const split = subject.id.lastIndexOf(":");
  const id = Number(subject.id.slice(split + 1));
  if (split <= 0 || !Number.isSafeInteger(id) || id <= 0) return undefined;
  return { conversationId: subject.id.slice(0, split), id };
}
