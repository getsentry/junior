import type { PluginLogger, PluginState } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GitHubDb } from "../db/database.js";
import { readGitHubDraftReviewers } from "../pull-request-requesters/draft-reviewers.js";
import { listGitHubPullRequestOpeners } from "../pull-request-requesters/store.js";
import {
  requestPullRequestReviewers,
  type GitHubInstallationEnv,
} from "./installation-requests.js";
import { loadPullRequestMergeState } from "./pull-request-merge-state.js";
import {
  latestActivity,
  removedOwnRequest,
} from "./pull-request-next-action.js";

const readyForReviewSchema = z.object({
  action: z.literal("ready_for_review"),
  pull_request: z.object({ number: z.number().int().positive() }),
  repository: z.object({ full_name: z.string().min(1) }),
  sender: z.object({ login: z.string().min(1) }).optional(),
});

export async function requestGitHubReviewersWhenReady(args: {
  body: unknown;
  db: GitHubDb;
  deliveryId: string;
  env: GitHubInstallationEnv;
  eventName: string;
  loadGitHubLogin?:
    | ((identityId: string) => Promise<string | undefined>)
    | undefined;
  log?: Pick<PluginLogger, "warn"> | undefined;
  state: PluginState;
}): Promise<void> {
  if (args.eventName !== "pull_request") return;
  const parsed = readyForReviewSchema.safeParse(args.body);
  if (!parsed.success) return;
  const target = {
    number: parsed.data.pull_request.number,
    repositoryFullName: parsed.data.repository.full_name,
  };
  try {
    const opener = (
      await listGitHubPullRequestOpeners(args.db, {
        numbers: [target.number],
        repositoryFullName: target.repositoryFullName,
      })
    ).get(target.number);
    if (!opener?.threadId) return;
    const named = await readGitHubDraftReviewers(args.state, target);
    const requester = named
      ? undefined
      : await args.loadGitHubLogin?.(opener.identityId);
    const readiedBy = parsed.data.sender?.login.toLowerCase();
    const candidates = named ?? (requester ? [requester] : []);
    if (candidates.length === 0) return;
    const { activity, reviewedBy } = await loadPullRequestMergeState(
      args.env,
      target,
      undefined,
    );
    const reviewers = candidates.filter((login) => {
      const lower = login.toLowerCase();
      return (
        lower !== readiedBy &&
        !reviewedBy.includes(lower) &&
        !removedOwnRequest(latestActivity(activity, login))
      );
    });
    if (reviewers.length === 0) return;
    await requestPullRequestReviewers(args.env, { ...target, reviewers });
  } catch (error) {
    args.log?.warn("GitHub pull request review request failed", {
      deliveryId: args.deliveryId,
      errorType: error instanceof Error ? error.name : "UnknownError",
      number: target.number,
      repository: target.repositoryFullName,
    });
  }
}
