const CORE_REGISTRATION_NAMES: ReadonlySet<string> = new Set([
  "artifacts",
  "automations",
  "bash-waits",
  "distillation",
  "event-search",
  "inbox",
  "live-activities",
  "memory",
  "mentioned-people",
  "notifications",
  "related-conversations",
  "slack-messages",
  "space-instructions",
  "todos",
]);

export function isCoreRegistrationName(name: string): boolean {
  return CORE_REGISTRATION_NAMES.has(name);
}

export function apiRoutePrefix(name: string): string {
  return isCoreRegistrationName(name) ? `/api/${name}` : `/api/plugins/${name}`;
}
