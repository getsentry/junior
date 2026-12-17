import type { PluginCodeChanges, PluginState } from "@sentry/junior-plugin-api";
import * as z from "zod";

const CHECK_TTL_MS = 30 * 60_000;

const repeatSchema = z.object({
  attempts: z.number().int().positive(),
  dueAtMs: z.number(),
});

type StoredRepeat = z.output<typeof repeatSchema>;

export interface GitHubConflictCheck {
  attempts: number;
  repositoryFullName: string;
}

function pushKey(repositoryFullName: string): string {
  return `merge-conflict-check:push:${repositoryFullName}`;
}

function repeatKey(repositoryFullName: string): string {
  return `merge-conflict-check:repeat:${repositoryFullName}`;
}

export async function listGitHubRepositoriesWithOpenPullRequests(
  codeChanges: Pick<PluginCodeChanges, "list">,
  repositoryFullName?: string,
): Promise<string[]> {
  const changes = await codeChanges.list({
    ...(repositoryFullName
      ? { repository: { name: repositoryFullName } }
      : undefined),
    state: "open",
  });
  return [...new Set(changes.map((change) => change.repository.name))].sort();
}

export async function scheduleGitHubConflictCheck(args: {
  codeChanges: Pick<PluginCodeChanges, "list">;
  dueAtMs: number;
  repositoryFullName: string;
  state: PluginState;
}): Promise<boolean> {
  const [stored] = await listGitHubRepositoriesWithOpenPullRequests(
    args.codeChanges,
    args.repositoryFullName,
  );
  if (!stored) return false;
  await args.state.setIfNotExists(pushKey(stored), args.dueAtMs, CHECK_TTL_MS);
  return true;
}

export async function claimGitHubConflictCheck(args: {
  claimedUntilMs: number;
  nowMs: number;
  repositoryFullName: string;
  state: PluginState;
}): Promise<GitHubConflictCheck | undefined> {
  const pushDueAtMs = await args.state.get<number>(
    pushKey(args.repositoryFullName),
  );
  const repeat = repeatSchema.safeParse(
    await args.state.get(repeatKey(args.repositoryFullName)),
  );
  let attempts: number;
  if (typeof pushDueAtMs === "number" && pushDueAtMs <= args.nowMs) {
    attempts = 1;
  } else if (repeat.success && repeat.data.dueAtMs <= args.nowMs) {
    attempts = repeat.data.attempts + 1;
  } else {
    return undefined;
  }
  await args.state.set(
    repeatKey(args.repositoryFullName),
    { attempts, dueAtMs: args.claimedUntilMs } satisfies StoredRepeat,
    CHECK_TTL_MS,
  );
  if (attempts === 1) await args.state.delete(pushKey(args.repositoryFullName));
  return { attempts, repositoryFullName: args.repositoryFullName };
}

export async function settleGitHubConflictCheck(
  state: PluginState,
  check: GitHubConflictCheck,
  retryAtMs?: number,
): Promise<void> {
  if (retryAtMs === undefined) {
    await state.delete(repeatKey(check.repositoryFullName));
    return;
  }
  await state.set(
    repeatKey(check.repositoryFullName),
    { attempts: check.attempts, dueAtMs: retryAtMs } satisfies StoredRepeat,
    CHECK_TTL_MS,
  );
}
