import type { PluginLogger, PluginState } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { readDraftReadiness } from "../draft-readiness.js";
import {
  readGitHubDraftChoice,
  setGitHubDraftChoice,
} from "../pull-request-requesters/draft-choices.js";
import { pullRequestRequiredChecksPass } from "../pull-request-review-again.js";
import { askRequesterToReview } from "./ask-requester.js";
import { logFailOpenFailure } from "./fail-open-log.js";
import {
  type GitHubInstallationEnv,
  loadReviewAgainReader,
  markPullRequestReady,
  splitRepository,
} from "./installation-requests.js";
import type { GitHubPullRequestMergeState } from "./pull-request-merge-state.js";
import {
  latestActivity,
  removedOwnRequest,
  sameLogin,
} from "./pull-request-next-action.js";
import type { GitHubPullRequestTarget } from "./pull-request-people.js";

export async function finishJuniorDraft(
  args: {
    env: GitHubInstallationEnv;
    log?: Pick<PluginLogger, "error" | "warn"> | undefined;
    state: PluginState;
  },
  target: GitHubPullRequestTarget,
  state: GitHubPullRequestMergeState,
  requester: { login: string | undefined; questionOpen: boolean },
): Promise<GitHubPullRequestMergeState | "changed" | undefined> {
  if (state.state !== "open" || !state.draft) return undefined;
  const approved = state.requesterApproved;
  if (
    !approved &&
    (requester.questionOpen || state.reviewDecision === "CHANGES_REQUESTED")
  ) {
    return undefined;
  }
  const asked = state.requestedReviewers.some((login) =>
    sameLogin(login, requester.login),
  );
  try {
    const choice = await readGitHubDraftChoice(args.state, target);
    if (choice === "leave") return undefined;
    const { owner, name } = splitRepository(target.repositoryFullName, "draft");
    const read = await loadReviewAgainReader(
      args.env,
      target.repositoryFullName,
    );
    const readiness = await readDraftReadiness(
      read,
      { name, owner },
      { base: state.baseRefName, number: target.number },
    );
    if (!approved && !pullRequestRequiredChecksPass(readiness.checks)) {
      return undefined;
    }
    const ready = choice
      ? choice === "mark_ready"
      : !/\bdrafts?\b/i.test(readiness.agentsMd ?? "") &&
        (approved || readiness.codeOwners.length === 0);
    if (ready) {
      await markPullRequestReady(args.env, {
        id: readiness.id,
        repositoryFullName: target.repositoryFullName,
      });
      await setGitHubDraftChoice(args.state, target, undefined);
      return "changed";
    }
    if (approved || asked || !requester.login) return undefined;
    if (removedOwnRequest(latestActivity(state.activity, requester.login))) {
      return undefined;
    }
    return await askRequesterToReview(args, target, state, requester.login);
  } catch (error) {
    logFailOpenFailure(args.log, "GitHub draft step failed", error, {
      number: target.number,
      repository: target.repositoryFullName,
    });
    return undefined;
  }
}

const convertedToDraftSchema = z.object({
  action: z.literal("converted_to_draft"),
  pull_request: z.object({ number: z.number().int().positive() }),
  repository: z.object({ full_name: z.string().min(1) }),
  sender: z.object({ type: z.string() }),
});

export async function keepDraftThatPersonConverted(args: {
  body: unknown;
  eventName: string;
  state: PluginState;
}): Promise<void> {
  if (args.eventName !== "pull_request") return;
  const parsed = convertedToDraftSchema.safeParse(args.body);
  if (!parsed.success || parsed.data.sender.type === "Bot") return;
  await setGitHubDraftChoice(
    args.state,
    {
      number: parsed.data.pull_request.number,
      repositoryFullName: parsed.data.repository.full_name,
    },
    "leave",
  );
}
