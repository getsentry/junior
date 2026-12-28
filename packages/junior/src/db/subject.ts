export interface InboxItemSubject {
  id: string;
  kind: string;
}

export function pluginSubjectKind(plugin: string, kind: string): string {
  return `${plugin}:${kind}`;
}

export function subjectKindPlugin(kind: string): string | undefined {
  const split = kind.indexOf(":");
  return split > 0 ? kind.slice(0, split) : undefined;
}
