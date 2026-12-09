/**
 * Junior finishes its own drafts in code, so no Turn starts only to mark one
 * ready. `design/github.md` owns the rules. The check suite and review
 * webhooks run this in the next action sync.
 */
import type { PluginLogger } from "@sentry/junior-plugin-api";
import { readDraftReadiness } from "../draft-readiness.js";
import { readGitHubRequiredChecksPass } from "../pull-request-review-again.js";
import { logFailOpenFailure } from "./fail-open-log.js";
import {
  type GitHubInstallationEnv,
  loadReviewAgainReader,
  markPullRequestReady,
  requestPullRequestReviewers,
  splitRepository,
} from "./installation-requests.js";
import type { GitHubPullRequestMergeState } from "./pull-request-merge-state.js";
import { sameLogin } from "./pull-request-next-action.js";
import type { GitHubPullRequestTarget } from "./pull-request-people.js";

/**
 * Mark an open Junior draft ready, or ask only its requester to review it,
 * and return whether GitHub changed. The requester's approval marks it
 * ready. Otherwise it waits for passing required checks, no change request,
 * and no open ask of the requester, such as Junior's question. Code owners,
 * or any mention of drafts in AGENTS.md, hold it for the requester.
 */
export async function finishJuniorDraft(
  args: {
    env: GitHubInstallationEnv;
    log?: Pick<PluginLogger, "error" | "warn"> | undefined;
  },
  target: GitHubPullRequestTarget,
  state: GitHubPullRequestMergeState,
  requester: { login: string | undefined; questionOpen: boolean },
): Promise<boolean> {
  if (state.state !== "open" || !state.draft) return false;
  const approved = state.requesterApproved;
  const asked =
    requester.questionOpen ||
    state.requestedReviewers.some((login) => sameLogin(login, requester.login));
  if (!approved && (asked || state.reviewDecision === "CHANGES_REQUESTED")) {
    return false;
  }
  try {
    const { owner, name } = splitRepository(target.repositoryFullName, "draft");
    const read = await loadReviewAgainReader(
      args.env,
      target.repositoryFullName,
    );
    if (
      !approved &&
      !(await readGitHubRequiredChecksPass(read, {
        name,
        number: target.number,
        owner,
      }))
    ) {
      return false;
    }
    const readiness = await readDraftReadiness(
      read,
      { name, owner },
      { base: state.baseRefName, number: target.number },
    );
    const held = /\bdrafts?\b/i.test(readiness.agentsMd ?? "");
    if (approved ? !held : !held && readiness.codeOwners.length === 0) {
      await markPullRequestReady(args.env, {
        id: readiness.id,
        repositoryFullName: target.repositoryFullName,
      });
      return true;
    }
    if (approved || !requester.login) return false;
    await requestPullRequestReviewers(args.env, {
      ...target,
      reviewers: [requester.login],
    });
    return true;
  } catch (error) {
    logFailOpenFailure(args.log, "GitHub draft step failed", error, {
      number: target.number,
      repository: target.repositoryFullName,
    });
    return false;
  }
}
