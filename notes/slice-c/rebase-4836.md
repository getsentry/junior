# Final rebase: keep getsentry/junior#4836 inside the app's close()

## What #4836 does (main e7ac99ec4)
- Only `packages/junior/src/chat/db.ts` changes. It adds no tests and
  changes no tests.
- `closeDb()` now runs `await Promise.allSettled(context.conversationTitles.values())`
  before `context.sql.close()`, the same order as `AppContext.close()`.
- Cause it fixes: the thread-input harness closed the pool with `closeDb`
  while a background title save was inside `recordActivity`'s transaction.
  The title's next statement opened a new pool (the reopen-after-close path)
  and waited on its own transaction's row lock until `statement_timeout`
  (30 s). The regression symptom is "ends a person's sign-in pause when the
  parent's input arrives" in `tests/integration/thread-input.test.ts`
  hanging. This is likely the same thread-input test-body timeout counted
  on the stack earlier (6/150 at #4732 and above).

## Where the behavior lives on the stack
- #4778 deletes `closeDb`. Every caller closes the app instead.
- `AppContext.close()` in `packages/junior/src/app/context.ts` (lines 63-65
  at 5bb3d3c69) already does
  `await Promise.allSettled(conversationTitles.values())` before
  `Promise.all([state.close(), sql.close()])`. That is #4836's behavior.
- #4781 also makes a closed pool throw "sql pool is closed" instead of
  opening a new one, so step 3 of #4836's deadlock can no longer happen.

## Conflict resolution rule
- In `src/chat/db.ts`, take the stack's side (no `closeDb`). Do not drop
  the title wait from `AppContext.close()`.
- `closeDb` callers on main at e7ac99ec4 are the old test callers and
  `packages/junior-evals/src/setup.ts`, which the stack already converted.
  After the rebase, `git grep -n closeDb -- packages` must be empty.

## Checks after the rebase
- `AppContext.close()` still awaits `conversationTitles` before closing SQL
  and state.
- `tests/unit/app-context-lifecycle.test.ts` and
  `tests/integration/thread-input.test.ts` pass. Run thread-input 20 times
  as the regression check for #4836's hang.
- Then re-measure the title-wait follow-up (report outline, follow-up 1) on
  the rebased top. Not before.
