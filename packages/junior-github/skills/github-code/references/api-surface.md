# GitHub commands and permissions

Use the tools in `SKILL.md` to create or update a PR, mark it ready for review or draft, submit a review, or resolve a review thread. Use supported REST endpoints for other writes. Do not send GraphQL mutations, for example with `gh api graphql`. The egress proxy denies them.

## Repo targeting

If the user omits `owner/repo`, use `github.repo` from `<configuration>`. Then pass `--repo owner/repo` to `gh`.

## Permissions

| Capability                   | Commands                                                                             |
| ---------------------------- | ------------------------------------------------------------------------------------ |
| `github.actions.read`        | `gh run list`, `gh run view`, `gh workflow list`, `gh workflow view`                 |
| `github.actions.write`       | `gh workflow run`, `gh run rerun`, `gh run cancel`                                   |
| `github.contents.read`       | `github_cloneRepository`, `git fetch`                                                |
| `github.contents.write`      | Git smart-HTTP `git push` to branches other than the default branch only             |
| `github.workflows.write`     | Workflow-file changes on push                                                        |
| `github.pull-requests.read`  | `gh pr view`, `gh pr list`, `gh pr diff`, `gh pr checks`                             |
| `github.pull-requests.write` | GitHub tools and supported REST writes                                               |

## Commands

| Operation               | Command                                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| Clone (default shallow) | `github_cloneRepository`. Do not use `git clone` or `gh repo clone`.                            |
| Fetch bounded base      | `git -C DIR fetch --depth=N origin BASE:refs/remotes/origin/BASE`                               |
| Deepen base             | `git -C DIR fetch --deepen=N origin BASE:refs/remotes/origin/BASE`                              |
| Unshallow               | `git -C DIR fetch --unshallow origin`                                                           |
| Shallow check           | `git -C DIR rev-parse --is-shallow-repository`                                                  |
| Branch / status         | `git -C DIR branch --show-current` / `git -C DIR status --short --branch`                       |
| Log / diff vs base      | `git -C DIR log origin/BASE..HEAD --oneline` / `git -C DIR diff origin/BASE...HEAD`             |
| Default branch          | `gh repo view owner/repo --json defaultBranchRef --jq .defaultBranchRef.name`                   |
| Create branch           | `git -C DIR checkout -b BRANCH`                                                                 |
| Commit                  | `git -C DIR add -A && git -C DIR commit -m "message"`                                           |
| Push                    | `git -C DIR push -u origin BRANCH`                                                              |
| Workflow dispatch       | `gh workflow run WORKFLOW --repo owner/repo --ref REF [-f key=value]`                           |
| Rerun / cancel          | `gh run rerun RUN_ID -R owner/repo [--failed]` / `gh run cancel RUN_ID -R owner/repo`           |
| Mark PR ready / draft   | `github_updatePullRequest` with `draft: false` / `draft: true`                                  |
| Request reviewers       | `gh api repos/owner/repo/pulls/NUMBER/requested_reviewers --method POST --input reviewers.json` |
| Link stacked PRs        | `gh stack link [STACK_NUMBER] PR_NUMBER...` (bottom to top)                                     |
| Restack                 | `gh stack rebase` then `gh stack push`, or `gh stack sync`                                      |
| Unstack                 | `gh stack unstack STACK_NUMBER`                                                                 |
| Submit review           | `github_submitPullRequestReview`                                                                |
| Set feedback status     | `github_updatePullRequestFeedback` (`addressed` on an inline comment also resolves its thread)  |
| PR comment / reply      | `github_commentOnPullRequest` (`in_reply_to` for a thread reply)                                |
| Resolve review thread   | `github_resolvePullRequestReviewThread`                                                         |
| Inline review comment   | `gh api repos/owner/repo/pulls/NUMBER/comments --method POST --input comment.json`              |
| View PR / checks        | `gh pr view NUMBER --repo owner/repo` / `gh pr checks NUMBER --repo owner/repo`                 |
| PR merge state          | `gh pr view NUMBER --repo owner/repo --json mergeStateStatus,reviewDecision,autoMergeRequest`   |
| Branch merge rules      | `gh api repos/owner/repo/rules/branches/BRANCH`                                                 |
| Diff PR                 | `gh pr diff NUMBER --repo owner/repo`                                                           |
| List runs               | `gh run list -R owner/repo --workflow WORKFLOW`                                                 |
| View run                | `gh run view RUN_ID -R owner/repo`                                                              |

## Notes

- Prefer `--json` where available.
- Do not wait for checks or runs in bash, such as with `gh run watch`, `gh pr checks --watch`, or a `sleep` loop. Watch with `watchEvents` and end the Turn: a PR for `pull_request.checks.*` events, or one Actions run, such as one that `gh workflow run` dispatched, for `workflow_run.completed` with resource type `workflow_run` and identifier `workflow-run:owner/repo:RUN_ID`. `gh workflow run` prints the run URL, which ends in the run ID. If it does not, read the ID with `gh run list -R owner/repo --workflow WORKFLOW --limit 1 --json databaseId,createdAt`.
- A local commit does not call GitHub. A push uses installation credentials. Workflow changes also need `workflows.write`.
- Deepen a shallow clone before work that needs old history. Do not force-push to work around missing history.
- Stacks: open each PR with `github_createPullRequest`, based on the branch below. When its base is the head of another open PR, the tool links it into a GitHub stack and returns `stack`; do not run `gh stack link` for it. No `stack` means GitHub could not stack it. Without local stack state, run `gh stack checkout STACK_NUMBER` first. Do not pass `--open`.
- Junior does not support merges, forks, repository administration, REST content or Git database writes, direct PR update or review writes, auto-merge, or GraphQL mutations.
- Reviews and inline comments use the App bot.
- PR labels/assignees use issue endpoints; load `github-issues` for those.
- In GitHub tool text, embed a local image by its sandbox path. The tool publishes it as a public image. A `gh api` write does not, so use `publishImage` first there. Do not use private Slack file links.
