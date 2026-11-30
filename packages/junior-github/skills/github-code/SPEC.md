# github-code skill contract

## Intent

Guide evidence-first GitHub repository work from inspection through a reviewable result without loading command and packaging detail on every run.

## Behavioral contract

- Resolve and inspect the repository before acting.
- Preserve unrelated work; reject destructive Git operations except `--force-with-lease` pushes to branches Junior pushed or the requester named.
- Treat shallow clones as inspection checkouts; deepen before history work; never force-push around missing ancestry.
- Install dependencies with the lockfile frozen mode before verification when needed.
- Name new branches for the change. Never put a person's name in a branch name, such as the user prefix of a tracker-suggested branch name.
- Finish every code change with a pushed PR, without asking, unless the user opts out or asked for investigation only. Open it as a draft unless the requester asks for a ready PR: opening a PR ready asks its code owners at once, and only the draft Watch checks the changed files against CODEOWNERS. An open scope question goes in the PR body, not in a stop. The Watch of a draft marks it ready when its required checks pass and no decision is open, so open decisions of a draft go in its PR body. A draft whose changed files have CODEOWNERS owners, or whose repo's root AGENTS.md asks for draft PRs or for a person to mark them ready, stays a draft unless the requester said to mark it ready, and Junior asks only the requester to review it on GitHub, which adds their Inbox item. When the requester approves a draft that Junior held, Junior marks it ready, so GitHub asks its code owners only then.
- After each push to a branch with an open PR, check mergeability. Resolve conflicts without asking, by merging the PR base branch (usually the default branch). Never rebase for this, except in a stack: a stack merges only with a linear history, so stacked PRs restack with `gh stack`. GitHub sends no event for a new conflict, and conflicted PRs get no new checks. The plugin publishes `pull_request.merge_conflict` for a watched PR only when another webhook event arrives for it, and for a Junior PR only while people work on it and never for a draft, so the post-push check stays.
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
