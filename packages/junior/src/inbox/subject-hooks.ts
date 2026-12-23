import type {
  CoreHooksContext,
  InboxSubjectHooks,
} from "@/chat/plugin-hooks/core-registration";

export function inboxSubjectHooks(
  app: CoreHooksContext,
  kind: string,
): InboxSubjectHooks | undefined {
  return app.coreRegistrations
    .map(({ coreHooks }) => coreHooks?.inboxItems?.subject)
    .find((subject) => subject?.kind === kind);
}
