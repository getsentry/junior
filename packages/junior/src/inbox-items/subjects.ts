import { ANNOTATION_SUBJECT_KINDS } from "@/threads/annotations";
import type {
  PluginInboxKindAction,
  PluginInboxSubjectKind,
  PluginRegistration,
} from "@sentry/junior-plugin-api";
import { webLink } from "@/chat/plugins/subject-links";
import { subjectKindPlugin, type InboxItemSubject } from "@/db/subject";
import { QUESTION_SUBJECT_KIND } from "@/questions/request";

export const INBOX_SUBJECT_KINDS = {
  automation: ANNOTATION_SUBJECT_KINDS.automation,
  question: QUESTION_SUBJECT_KIND,
  reply: "reply",
  todo: "todo",
} as const;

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
): { threadId: string; id: number } | undefined {
  if (subject.kind !== INBOX_SUBJECT_KINDS.todo) return undefined;
  const split = subject.id.lastIndexOf(":");
  const id = Number(subject.id.slice(split + 1));
  if (split <= 0 || !Number.isSafeInteger(id) || id <= 0) return undefined;
  return { threadId: subject.id.slice(0, split), id };
}
