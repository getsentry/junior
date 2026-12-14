/**
 * Junior finishes its own drafts in code, so no Turn starts only to mark one
 * ready. `design/github.md` owns the rules. The check suite and review
 * webhooks run this in the next action sync.
 */
import type { PluginLogger, PluginState } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { readDraftReadiness } from "../draft-readiness.js";
import {
  readGitHubDraftChoice,
  setGitHubDraftChoice,
} from "../pull-request-requesters/draft-choices.js";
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
 * and return whether GitHub changed. Approval marks it ready. Otherwise it
 * waits for passing required checks, no change request, and no open ask of
 * the requester. The requester's choice, or else code owners or a mention of
 * drafts in AGENTS.md, can hold it for the requester.
 */
export async function finishJuniorDraft(
  args: {
    env: GitHubInstallationEnv;
    log?: Pick<PluginLogger, "error" | "warn"> | undefined;
    state: PluginState;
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
    const choice = await readGitHubDraftChoice(args.state, target);
    if (choice === "leave") return false;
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

const convertedToDraftSchema = z.object({
  action: z.literal("converted_to_draft"),
  pull_request: z.object({ number: z.number().int().positive() }),
  repository: z.object({ full_name: z.string().min(1) }),
  sender: z.object({ type: z.string() }),
});

/**
 * Leave a pull request that a person converted to a draft to people, so code
 * does not mark it ready again. Junior's own conversion leaves the choice as
 * it is.
 */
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
