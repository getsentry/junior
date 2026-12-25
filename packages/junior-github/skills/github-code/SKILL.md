---
name: github-code
description: Work with GitHub repositories, source code, branches, commits, pull requests, reviews, diffs, CI, and repository credentials. Use for implementation, source investigation, clone/fetch/branch workflows, PR creation or updates, review feedback, GitHub Actions checks, and repository permission failures. Prefer this skill for repository tasks even when they concern a Sentry product.
metadata:
  exposure: direct
  tools: github_updatePullRequest github_commentOnPullRequest github_submitPullRequestReview github_getStatus
---

# GitHub code

Use `git` and `gh` for repository work.

| Action                          | Tool / command                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Create PR                       | `github_createPullRequest` (not `gh pr create`)                                                               |
| Update PR title/body/base/state | `github_updatePullRequest`                                                                                    |
| Mark PR ready / draft           | `github_updatePullRequest` with `draft: false` / `draft: true`                                                |
| Submit PR review                | `github_submitPullRequestReview`                                                                              |
| Comment on PR / reply in thread | `github_commentOnPullRequest` (`in_reply_to` for a thread reply)                                              |
| Resolve review thread           | `github_resolvePullRequestReviewThread`                                                                       |
| Clone missing repo              | `github_cloneRepository` (not `git clone` or `gh repo clone`); on Workspace match error use `switchWorkspace` |

## Open when needed

| Need                               | Read                                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------------------- |
| Commands and permissions           | [references/api-surface.md](references/api-surface.md)                                 |
| Edit, verify, and open a PR        | [references/workflow.md](references/workflow.md)                                       |
| Command, permission, or CI failure | [references/troubleshooting-workarounds.md](references/troubleshooting-workarounds.md) |

## Always

- Use the requested repo. Otherwise use `github.repo` from `<configuration>`.
- Pass `--repo owner/repo` to `gh`. Use `git -C PATH` for local repos.
- Read each applicable `AGENTS.md` before edits.
- Keep unrelated work. Never delete refs or make destructive merges.
- Force-push only with `--force-with-lease`, and only to branches Junior pushed or the requester named.
- Use repository evidence. Report only checks you ran.
- Push before `github_createPullRequest`. Never ask for a token for bot pushes.
- When an error names a tool, use it. Change permissions only when GitHub rejected the request.
- Stop for an unclear target, missing access, destructive work, or a GitHub permission failure.
- Code changes always end in a pushed branch and a PR. Do not ask whether to open one. Skip it only when the user opts out or asks for investigation only.
- A choice that does not block the work is not a reason to stop: make the conventional choice, open the PR, and name the choice in one line of the PR body. Ask a question that only a person can answer the way your instructions say to ask, not in the PR body. Do not add a section such as `## Open decisions` or `## Open questions` to a PR body: it asks nobody.
- When the required checks of a draft pass, Junior marks it ready or asks only the requester to review it. Do not do this yourself. When the requester chooses what happens then, set `when_checks_pass` on `github_createPullRequest` or `github_updatePullRequest`: `mark_ready` or `keep_draft`. While the draft waits on your question to the requester, set `keep_draft`, and `default` after they answer.
- When a step waits for a PR to merge, such as a follow-up PR or a release, add it as a To-do assigned to yourself before the Turn ends.
- Link the PR. Mention checks only when they failed or were skipped.

Do not install or repair the GitHub plugin from this skill.
