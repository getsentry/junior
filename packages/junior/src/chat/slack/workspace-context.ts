import { AsyncLocalStorage } from "node:async_hooks";

const workspaceTeamIdStorage = new AsyncLocalStorage<string>();

export function runWithWorkspaceTeamId<T>(
  teamId: string | undefined,
  fn: () => T,
): T {
  if (!teamId) return fn();
  return workspaceTeamIdStorage.run(teamId, fn);
}

export function getWorkspaceTeamId(): string | undefined {
  return workspaceTeamIdStorage.getStore();
}
