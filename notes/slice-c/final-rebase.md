# Final rebase of the slice C stack

Run this once, after the final delete PR is open. Run it again each time
main moves before Thomas merges #4793. `ci / required` on #4793 is the
backstop: a new caller of a deleted getter fails typecheck there.

## Before the rebase

1. Record the old base: `OLD=$(git merge-base origin/jr/slice-c-combined origin/main)`.
2. Rebase every stack branch and `jr/slice-c-combined` onto current
   `origin/main`, like the 17:0xZ rebase in `plan.md`. Resolve conflicts.
3. Keep #4836's behavior: `close()` lets in-flight title saves finish. That
   wait now lives in the app's `close()`. Say where it is in the report.
4. Check out the rebased top (`jr/app-context-delete`, or the newest stack
   branch) in `/vercel/sandbox/repos/junior`. Export `DATABASE_URL` and
   `REDIS_URL`.

## Steps 1–3: `scripts/final-rebase.sh $OLD [step...]`

The script stops if HEAD is not on `origin/main`. Its logs go to
`/tmp/jr/final-rebase/`, and `summary.txt` collects the results.

1. **Migrate main's new code.** The script lists the files under
   `packages/` that main added or changed since `$OLD`
   (`main-changed.txt`). On junior's tests it renames the old fixtures
   (`installTestAppContext`, `installFreshAppContext`), then runs the saved
   codemods: `unit.cjs` and `unit2.cjs` for `getAppContext()` reads,
   `hook.cjs` for installs in `beforeEach`, `testapp.cjs` and `closeapp.cjs`
   for `createApp` calls, and `dropunused.py`. It does not change other
   files. It lists each removed getter in `src`, evals, and dashboard code in
   `manual.txt`. Thread `app` through those by hand, the way the owning stack
   PR did. Then fix the tsc errors (`tsc-<package>.log`) and commit.
2. **Gate** (`final-rebase.sh $OLD 2`, on the committed tree):
   - `git grep -n "getAppContext\|installAppContext\|getChatConfig\|getDb\b\|getStateAdapter" -- packages`
     finds nothing. Tests of the deleted definitions are the only allowed
     hits. List each one as a `path:line` prefix in
     `final-rebase-allowed.txt`, and in the report. At f4fb08733 there are
     none, so that file does not exist.
   - `perfile.mjs <main> HEAD` passes against the main SHA of the rebase.
   - `gate.sh` passes: tsc for junior, junior-evals, and junior-dashboard,
     the checks, unit and component tests, and the integration files that
     main changed.
3. **Regenerate** (`final-rebase.sh $OLD 3`):
   - Ratchet totals, main to top: `metrics.py` writes `final-ratchets.txt`.
   - "Updating an open PR after this merges": `sigdiff.cjs`, `headsup.sh`,
     then `gen-updating.py`. It must print `problems: none`. The result is
     `report-updating-open-prs.md`.
   - "Read these" file:line lists: `reanchor.py` reads
     `read-these-anchors.tsv` (one `label<TAB>path<TAB>regex` row for each
     item in `read-these-1-8.md`, `read-these-reviewer-4718-4728.md`, and
     `report-readthese-extra.md`) and writes `read-these-anchored.md`. Write
     the TSV before the first run. A missing match fails the step.
   - When all of these pass, the script writes `final-rebase-last-run.txt`:
     `Last migrated against main <sha> at <time>, top <sha>.`

## After the script

- Push the stack and `jr/slice-c-combined` (`--force-with-lease`). Push
  the notes.
- If the stack branches were rebased too, update each stack PR body's
  ratchet lines with `fixratchets.py` (inputs: `pre-rebase.txt` and the
  bodies in `/tmp/jr/bodies`).
- Update the #4793 body from `final-ratchets.txt`,
  `report-updating-open-prs.md`, and `read-these-anchored.md`.
- The report quotes `final-rebase-last-run.txt`, for example: "Last
  migrated against main abc1234 at 2026-12-01T02:10Z."

## When main moves again

Use the main SHA from `final-rebase-last-run.txt` as `$OLD`. Rebase, then
run steps 1–3 again.
