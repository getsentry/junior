import type { PluginCodeChanges, PluginState } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { scheduleGitHubConflictCheck } from "./store.js";

export const CONFLICT_CHECK_DELAY_MS = 2 * 60_000;

const pushSchema = z.object({
  deleted: z.boolean().optional(),
  ref: z.string(),
  repository: z.object({
    default_branch: z.string().min(1),
    full_name: z.string().min(1),
  }),
});

export async function scheduleGitHubPushConflictCheck(args: {
  body: unknown;
  codeChanges: Pick<PluginCodeChanges, "list">;
  now: Date;
  state: PluginState;
}): Promise<boolean> {
  const parsed = pushSchema.safeParse(args.body);
  if (
    !parsed.success ||
    parsed.data.deleted ||
    parsed.data.ref !== `refs/heads/${parsed.data.repository.default_branch}`
  ) {
    return false;
  }
  return await scheduleGitHubConflictCheck({
    codeChanges: args.codeChanges,
    dueAtMs: args.now.getTime() + CONFLICT_CHECK_DELAY_MS,
    repositoryFullName: parsed.data.repository.full_name,
    state: args.state,
  });
}
