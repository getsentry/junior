# github-code skill contract

## Intent

Guide evidence-first GitHub repository work from inspection through a reviewable result without loading command and packaging detail on every run.

## Behavioral contract

- Resolve and inspect the repository before acting.
- Preserve unrelated work; reject destructive Git operations except `--force-with-lease` pushes to branches Junior pushed or the requester named.
- Treat shallow clones as inspection checkouts; deepen before history work; never force-push around missing ancestry.
- Install dependencies with the lockfile frozen mode before verification when needed.
- Finish every code change with a pushed PR, without asking, unless the user opts out or asked for investigation only. `github_createPullRequest` opens a draft unless the agent passes `draft: false`, which it does only when the requester asks for a ready PR: opening a PR ready asks its code owners at once, and only the draft step checks the changed files against CODEOWNERS. A choice that blocks nothing is made and named in the PR body, not a stop. A real question is asked as a question, never written into the PR body, because a list of open decisions there asks nobody. Code, not the agent, marks a draft ready when its required checks pass and no reviewer requests changes, so no Turn starts for it. A draft whose changed files have CODEOWNERS owners, or whose repo's root AGENTS.md mentions drafts, stays a draft, and Junior asks only the requester to review it on GitHub. The requester's choice, saved with `when_checks_pass`, wins over both: `mark_ready` marks it ready, and `keep_draft` keeps it a draft, also after they approve. A draft that a person converted back is left to people. The agent marks it ready itself only when the requester says to do it now. When the requester approves a draft that Junior held, Junior marks it ready, so GitHub asks its code owners only then.
- Record each step that waits for a PR to merge as a To-do assigned to Junior itself, not only as prose in the PR body or reply.
- Do not poll mergeability after a push. The plugin reads the merge state a few seconds after Junior's push and publishes `pull_request.merge_conflict` for a watched PR that the push left conflicting. The event's guidance owns the fix: merge the PR base branch, never rebase, except in a stack, which restacks with `gh stack`.
- Do not wait for checks or workflow runs in bash (`gh run watch`, `gh pr checks --watch`, `sleep` loops). A wait in bash holds the Turn and polls GitHub. The skill points to the event that a watch delivers instead.
- Write conventional PR titles and short plain-English bodies; keep check results out of the PR body.
- Report exact validation and permission failures.
- For 5xx, timeout, and connection failures, and for stalled or unexplained check failures, check GitHub status with `github_getStatus` (or the incidents on a `pull_request.checks.failed` event) before diagnosing. Report a matching incident as the likely cause; with no match, do not blame an outage.

## Runtime architecture

- `SKILL.md`: always-on rules and reference router.
- `references/api-surface.md`: command and permission lookup.
- `references/workflow.md`: edit, verify, and PR packaging.
- `references/troubleshooting-workarounds.md`: failure recovery.

The GitHub plugin manifest owns runtime install, OAuth, and env setup. Do not move those into this skill.

## Triggers

Should trigger for implementation, source inspection, clone/fetch/branch work, commits, PRs, reviews, CI, and repository credential failures.

Should not trigger for issue-only ops, non-GitHub ticketing, product telemetry, or docs with no repository task.

## Validation

1. Run the repository skill validator.
2. Confirm all referenced files exist.
3. Confirm `SKILL.md` stays a router (workflow detail lives in references).
4. Confirm code-edit completion always opens a PR, and an open scope question does not stop it.

## Maintenance

Keep always-on policy in `SKILL.md`. Move syntax matrices, packaging steps, and failure tables to routed references. Delete duplicates instead of restating them.
