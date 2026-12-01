PARENT PLAN (11-30 ~09:20Z)
A) PR1-8 review fixes in owning PRs, before PR37 continues:
 - #4727 createTurnLifecycle rename + walk2 proof; per-file counts (services.ts 3->5, paused-turn.ts 3->4) must not exceed main
 - #4722 app.ts:716 ACP acpRuntime caches context.sql.db(): pass app.sql, .db() per use
 - #4718 useDatabase() before useAppContext() in agent-run-agent-continue / -mcp-progressive-loading / -provider-retry / -sandbox
 - #4718 tests/fixtures/postgres/setup.ts: unsubscribe diagnosticsChannel in afterAll; counter in closure (no module let)
 - #4719 api/conversations/auto-archive.ts:50-58 ArchiveRun JSDoc back on type
 - nits: one shared QueryBuilder export (6 copies); handlers/auto-archive GET(app, request)
 - #4662: remove 4 `?? app.stores.conversations` / `?? createPausedTurns(app)` fallbacks (required param); big -> follow-up
 - Script per-file ratchet check vs main (all baselines) -> report
 - Test cleanup must remove ~820 getAppContext() test calls added #4719-#4728 + junior-evals/src/fixture/history.ts:511
 - Eval shard 30-min timeouts: judge on combined PR CI (stack bug unless pull-request-reviews.eval.ts)
B) Final: jr/slice-c-combined from top branch rebased on main, one commit per stack PR in order, PR into main, ! title, reviewer thomasjiangcy, ready. Body = final report:
 title follow-up; commits list linking PRs; Read these (reviewer hunk lists, agent:366a8fd60d2e6796770932c1228a84d1, #4718-#4728); breaking exports + junior-prod tarball check (worktree, install, typecheck, check, build:ci, grep each export) + whether junior-prod needs PR; ratchets start->end with PR30 rename and PR33 15/49/14 tables; CI times vs main medians (PR comment if rejected); remaining no-host-globals per getter; follow-ups: AI Gateway allow-list gap, pi-ai last-writer-wins, #4751 stale, SQL reopen, per-file baseline-growth check.
 Leave stack PRs open; after merge close each with link. Done = green ci/required, rebased on main, mergeable, no open threads -> report link + head SHA.
PROGRESS (10:00Z): review fixes applied via rebase --update-refs (not yet pushed). New local heads in /tmp/jr/verify.txt. 
- createTurnLifecycle rename at #4727: no-host-globals drop of 23 per branch is rename-only. walk2: at #4727 reaches getStateAdapter/getDefaultRedisStateAdapterFor/getConnectedStateContext/getChatConfig/getAppContext/installed via publishTerminal->publishAgentUpdate->findUpdateWatches->findMatchingWatches (events/store.ts:718-726, state/adapter.ts) (/tmp/jr/walk-tl-4727.txt). At #4761 still getChatConfig via redisStateKey (state/adapter.ts:340). Clean of app globals from #4766 (chat-config-delete) on; top only logging module lets (logging.ts:572-574) + SERVICE_INSTANCE_ID (deployment.ts:66) (/tmp/jr/walk-tl-top.txt).
- pausedTurns fallback removed at #4727 (createSlackRuntime requires pausedTurns; production.ts + 2 slack tests pass createPausedTurns(app)).
- conversationStore fallbacks (turn-cursor x3 @#4727, turn-session-routing + 9 more @#4759) -> FOLLOW-UP: required param = ~104 call sites at #4727; dropping param breaks failure-injection tests (checkpoint.test failingConversationStore).
- subqueries: src/db/subqueries.ts (#4719), used in #4719/#4724/#4726 files + main's inbox-snoozes.
- ACP: createAcpConversations option sql: Pick<JuniorSqlExecutor,"db">, .db() per use (#4722).
- GET(app, request) (#4719). setup.ts connectWorkerDatabase closure + afterAll stop (#4718). hook order (#4718).
- Reviewer 'Read these' lists for #4718-#4728 saved: /tmp/jr/read-these-1-8.md (re-anchor lines on combined branch; add own lists #4729+).

## ~10:45Z PR36 call-site redesign (parent order: review fixes [done] -> PR36 change -> SQL-pool PR38 -> test migration)
- Registry path report: /tmp/jr/report-registry-paths.md (only non-app path = eval judge; no registry needed) -> switched to call-site design.
- New: src/chat/pi/model-streams.ts modelStreamFor(state) (normalizeContext + env-key fallback + streamSimpleAnthropic for Messages; compat streamSimple otherwise). registerModelStreams + retire chain deleted. completeText takes required stream; core-model passes modelStreamFor(app.state); createGatewayModelClient(app); traced-stream/recorder base required; judge passes compat streamSimple (2 lint disables). sdk.ts drops getApiProvider/registerApiProvider/streamAnthropic. NOTE: test-arch bans the name createModelStream (existing test fixture) -> named modelStreamFor.
- A/B test rewritten: each app reads only own state; closed B call fails reading only B.
- New body: /tmp/jr/pr36-body.md. Uncommitted on jr/gateway-filter-app; then squash #4775's 3 commits + this into one, rebase jr/state-fixtures, push both.
- Then PR38 SQL pool: db()/transaction() throw "sql pool is closed" after close; delete afterEach(closeDb) reopen patterns.
- 10:3xZ PR36 done: #4775 squashed to one commit 4e106e222 ("Apply the provider filter at each app's model calls"), #4778 rebased 2903d388c; pushed; title+body updated (/tmp/jr/pr36-body.md). sdk keeps streamAnthropic (evals test uses it). Local: unit+component 2962 pass at #4775; integration 1679 pass + 1 load timeout (scheduled-automation-tools, passes alone). Final report follow-ups: drop "pi-ai last-writer-wins" (Junior no longer registers); note eval judge is unfiltered (eval tooling).
- ~10:55Z PR38 OPEN: getsentry/junior#4781 jr/sql-pool-closed d43197cbf (base jr/state-fixtures). Body /tmp/jr/bodies/4781.md. Local full green except load timeouts passing alone.
- #4775 body Known-limits edit (-> "#4781 makes it throw") NEEDS PARENT CONFIRMATION (asked via messageAgent with the registry-path report). Body ready at /tmp/jr/pr36-body.md. Don't post until confirmed.

## Test migration design (PR39+), counts at jr/sql-pool-closed: 5860 getAppContext() in tests
- unit 772/89 files, component 1428/79, integration 3329/243, fixtures 216/39, evals src 71 + tests 6, dashboard tests 38.
- Integration setup (tests/fixtures/integration-app-context-setup.ts) installs a per-test app via installTestAppContext in beforeEach; no integration file calls useAppContext.
- Plan: useAppContext(input) RETURNS an accessor `() => AppContext` (closure var set in its beforeEach; no module state). Files: `const app = useAppContext()`; replace getAppContext() -> app(). Integration: setup stops installing; each file calls useAppContext() (or a useIntegrationApp()).
- Non-mechanical: files that call installTestAppContext/installFreshAppContext/createApp mid-test and then getAppContext() expecting the NEW context (unit 14, component 16, integration 23 files) -> use the returned value. Fixtures (39 files) take `app` param; callers pass app().
- Split: PR39 fixtures + accessor; PR40 unit; PR41 component; PR42+ integration (split by subfolder); evals/dashboard; then final delete of installAppContext/getAppContext/installed.
- ~12:0xZ createTurnLifecycle rename moved #4727 -> #4766 (scripts /tmp/jr/unrename.py, keepname.py). Trees #4727..#4765 keep getTurnLifecycle(app) (+23 nhg each, every PR total still drops: 1318>1297>...>302>124). #4766+ trees unchanged except the regex keeps getTurnLifecycle. All 32 branches force-pushed. Bodies 4727/4766/4772/4778 updated. Pre-existing intermediate per-file raise: list-agents.ts 2->3 from #4726 (not rename). perfile.mjs now reads .txt baselines (16 files); top vs origin/main: 0 raised.
- 11:1xZ #4775 body Known-limits edit posted (parent confirmed). bodies/4775.md = pr36-body.md.
## Migration design v2 (branch jr/test-app-fixtures on jr/sql-pool-closed, empty so far)
- Codemod /tmp/jr/mig/fixtures.cjs (analysis /tmp/jr/mig/analysis.json): 127 fixture fns read getAppContext (112 direct), 235 test files call them. Non-call refs: finishRun passed as onRun (wrap), closeConversationFixture/tearDownInboxItemCards as hooks (their state/sql closes are redundant -> delete closes / helper), typeof X refs (Parameters<typeof X>[0] -> [1]).
- Handle: useAppContext(input) returns TestApp = (() => AppContext) & { swap(ctx) } (per-call closure; swap lasts to test end). useConfig/patchConfig take the handle and swap (still installAppContext during transition).
- Manual-review files (getAppContext + ...): createApp 73, installTestAppContext 43, installFreshAppContext 10, useConfig/patchConfig 67 -> after createApp, use app.context; after installTestAppContext, use its return.
- Integration: setup keeps installing during transition (evals use it too); integration files add `const testApp = useAppContext()`; drop the install from setup in the last integration PR, evals PR after.

## PR39 #4786 jr/test-app-fixtures @6de99c3c7 (opened 11:5xZ)
- Fixtures take app; tests pass getAppContext() (+1516 calls: 5745 -> 7261 in tests).
- Semantic fixes: inboxItemCardHarness uses patchConfig copy; createAgent uses useConfig copy; createGitHubApp() uses createApp context (no app param).
- durable-queue harness carries q.app; objects.test hoists per test; github-pull-request-ask DASHBOARD const (file-length).
- Local: unit+component 2963 pass; integration 1679 pass, 1 load timeout (model-message-history "sends the open To-dos again", 5s; passes alone x2).
- Scripts: /tmp/jr/mig/{fixtures.cjs,addarg.cjs,imports.py,unused.py,hoist.cjs,qapp.cjs}
- Trap for folder PRs: fixtures that hold app lazily (harnesses) miss later patchConfig in the test; use returned values.

## Test app handle: chosen pattern (parent check, 2026-11-30 ~12:00Z) — REPLACES the "Handle ... swap(ctx)" line above
- No module state in fixture modules. No swap(). No shared handle that anything mutates.
- `const testApp = useAppContext(input)` at file/describe scope RETURNS an accessor `() => AppContext`. The app lives in a variable inside that call's closure (owned by the caller's describe), set in that call's beforeEach, read by the caller's tests. The accessor throws outside a test. Fixture module keeps nothing.
- `input` may be a function `() => TestAppContextInput`, evaluated in beforeEach, for config that depends on env stubbed earlier in beforeEach (covers the 20 beforeEach swaps).
- Config swaps: `const app = useConfig(testApp(), ...)` / `patchConfig(testApp(), ...)` return a NEW app; the test uses that value for the rest of its body and passes it to helpers. They keep the transitional installAppContext until the last PR.
- installTestAppContext/installFreshAppContext take the base explicitly (`installTestAppContext(input, base?)` -> no `previous` inheritance; app-context.ts:95-103 inherits the installed config today). Callers use the returned app.
- File-local helpers that read getAppContext() (31 swap sites call one after a swap, list in /tmp/jr/mig/swaps.json `indirect`) take `app` as a parameter.
- Integration transition (no double app build): integration setup's beforeEach puts its per-test app on the Vitest test context (`ctx.app`, typed by augmenting `TestContext`); `useIntegrationApp()` returns an accessor set from `ctx.app` in its own beforeEach (runs after setup's). Setup's installAppContext is dropped in the last integration PR; evals PR after.
- Alternative not chosen: `test.extend` fixtures (every `it` signature changes and helpers still need app passed).
- Classifier: /tmp/jr/mig/swaps.cjs -> swaps.json (177 sites / 70 files: it 149, test 2, it.each-in-describe 2, beforeEach 20, helper 4; 31 indirect).

## ~17:xxZ PR40 OPEN getsentry/junior#4792 jr/test-unit-app (base jr/test-app-fixtures)
- Stack rebased onto main a0abad320 (all 39 pushed; gh stack local metadata re-imported via unstack --local + checkout 4786).
- useAppContext(input | () => input) returns accessor; per-call closure. Codemods: /tmp/jr/mig/{unit.cjs (getAppContext->testApp + swap const), unit2.cjs (after build/install/swap in a test body use returned app; helpers take app), unit3.cjs (same for getAppContext files), hook.cjs (beforeEach install -> useAppContext at same hook order), hbuild.cjs (helpers that build apps)}.
- Pitfalls: pass2 can declare the same name twice in one body (tsc catches); unit3 adds helper call args without changing the helper (fix by hand).
- Unit 892 getAppContext() removed; only app-context-lifecycle.test.ts keeps it (tests the install). unit+component 2966 pass locally.
- jr/slice-c-combined reset to jr/test-unit-app and pushed. Draft combined PR NOT opened: needs parent confirmation (tool default review request).
- Next: PR41 component folder (same codemods), then integration by subfolder, evals, dashboard, final delete.
- ~17:0xZ Draft combined PR OPEN: getsentry/junior#4793 (jr/slice-c-combined -> main, draft, no reviewer). Stack rebased again onto main a5e10b55b (conflicts: event-embedding.ts -> /tmp/jr/embfix.py; search-conversation-events.test.ts take main + appDb()). All 40 + combined pushed; combined head a479460ab MERGEABLE. Main since: 721f2ca13 (#4703) merges clean.
- Next: PR41 component folder via gh stack add on jr/test-unit-app.
- ~17:20Z PR41 OPEN getsentry/junior#4796 jr/test-component-app 9bec0ff7a (base jr/test-unit-app). Component getAppContext() calls gone except cli/cli-app-context + cli/chat-cli (they check the CLI's install; rewrite in final-delete PR). Local unit+component 2966 pass. Combined reset to 9bec0ff7a.
- New codemods: /tmp/jr/mig/helperize.cjs (helper takes app), dedupe.py (repeated const names in a test).
- Parent rule: thread-input/turn-wait timeouts on #4733/#4765 -> confirm close() title wait before any change; then one small PR below #4733 (title gen owned work cancelled by close via signal). At 17:0xZ both PRs' integration PASSED on new SHAs (the ci/required fail was a cancelled duplicate run), so no fix.
- Next: PR42+ integration by subfolder.
- ~18:0xZ PR42 OPEN getsentry/junior#4797 jr/test-integration-app fecaf370b (slack, tool-support, tools, codemode). Setup install STAYS until the last integration PR (then: tests/fixtures/integration-database-setup.ts with useDatabase only, vitest.config integration setupFiles -> it, evals keep integration-app-context-setup.ts; addhook.cjs for files with no app use). Root files durable-queue/child-agent-concurrency are at 998 lines: watch file-length when migrating (dedupe helpers, don't split across test-architecture baselines). New codemods: addhook.cjs, rt.py (createRuntime returns app), cappbefore.py (createApp in beforeEach -> describe let app + helpers take app).
- turn-wake-queue failure on run 46465329806 (a479460ab): "fetch failed / other side closed" UND_ERR_SOCKET from the local queue server; 5/5 local passes on a479460ab and 5/5 on main a5e10b55b -> flake; reran failed jobs (attempt 2).
- Next: PR43 integration/api (122 files), PR44 integration root (124 files) + setup removal, evals, dashboard, final delete.
- 17:4xZ turn-wake-queue: #4796 run 46471077937 attempt 1 at 9bec0ff7a: integration + ci/required PASS (no recurrence). #4792 run 46465329806 attempt 2 PASS. Flake evidence: CI error was UND_ERR_SOCKET "other side closed" (not an assertion); local 5/5 on a479460ab and 5/5 on main a5e10b55b. "Read these" extra lines: /tmp/jr/report-readthese-extra.md.
/tmp/jr/plan.md: PR43 #4802 jr/test-integration-api b57899c11; deferred api files in /tmp/jr/api-defer.txt + people/fixture.ts (PR43b)

## Final body: "Updating an open PR after this merges" (parent ask, 11-30)
- Draft: /tmp/jr/report-updating-open-prs.md, made by /tmp/jr/gen-updating.py.
- Before finalizing: python3 /tmp/jr/sigdiff.py; /tmp/jr/headsup.sh; python3 /tmp/jr/gen-updating.py (must print "problems: none", and getAppContext/installAppContext must be gone at the top).
- Re-run the probe (src/zz/probe.ts and tests/zz-probe.test.ts: getDb, getChatConfig, defaultTimezone(), readUserSettings("u1"); tsc + ast-grep scan --rule ast-grep/rules/no-host-globals-baseline.yml) for fresh example messages, then delete it.
- It goes in the #4793 body with the rest of the final report. No edit before then.
- 19:3xZ turn-wake-queue UND_ERR_SOCKET flake again on #4797 af7db1d48 run 46492263758 (2nd occurrence, same signature); reran failed jobs once.

## ~20:1xZ Warden MF3-8ZT on #4760 (comment 4743574980): bulk Redis keys used installed prefix for any AppState
- Fix in #4760 (e5d4ece5a): AppState.keyPrefix; connectedRedisStateAdapter -> connectedRedisState(state) returns {adapter, keyPrefix}; redisStateKey(keyPrefix,key); timer-index + task-execution redisIndexKey take the state's prefix. Test: state-batch-redis "keeps each app state's batched keys under its own key prefix" (fails before fix).
- #4766 replay: app params that only fed the prefix removed (cascade via /tmp/jr/cascade.sh, dropfirst.py, dropunusedapp.py): #4766 now 352 files +2615/-1809 (was 360 +3189/-2171).
- Replayed to top e1e06dd10 (local, not pushed yet). Gate: /tmp/jr/gatewt.sh in wt-main -> /tmp/jr/gatewt.log.
- After push: reply on 4743574980 (in_reply_to), mark addressed, resolve thread. Bodies of #4760/#4766 may need ratchet-line updates (parent confirmation needed before edits).
- 20:3xZ pushed 16 branches (top e1e06dd10) + jr/slice-c-combined=e1e06dd10. Gate: tsc 0 on all 18 rebased commits (wt-main after plugin-api dist rebuild), checks/ag/baseline/format pass; unit+component 2966 pass at top.
- 20:4xZ Warden 4743574980 replied (discussion_r4745002423), marked addressed, thread resolved. #4797 turn-wake-queue rerun (attempt 2) passed. Next: CI on the new heads; PR43b.

## 21:12Z
- PR43b = getsentry/junior#4832 (jr/test-integration-api-b 0ce7ddb36, base jr/test-integration-api). combined reset to 0ce7ddb36.
- junior-evals types fixed in #4760 fd32012c2 (connectedRedisState + keyPrefix); replayed 17 branches, pushed with lease. step.sh now runs evals+dashboard tsc. Warden threads on #4760 (4745197325) and #4766 (4745271838) replied/marked/resolved.
- A/B: /tmp/jr/ab2.sh (log /tmp/jr/ab.log). Pairs 1-5: 0 timeouts on both. Pair 5 #4732 started 3.5 min late (gh 502). Stack push at ~21:08Z overlaps pair 5/6 load. Durations per pair: python3 /tmp/jr/abparse.py 4731-N.log 4732-N.log.
- Leak probe: not confirmed (0 leftover sessions/locks at any BEGIN on either branch).

## 21:53Z
- A/B done: 20/20 success, 0 timeouts (pairs 1-10, /tmp/jr/ab.log). #4732 vitest wall slower in 6/10 pairs, mean +25 s.
- turn-wake-queue: main 0/60, stack 2/248, other PRs 1/221 (getsentry/junior#4815, 1-commit PR off main, same UND_ERR_SOCKET) -> existing flake. Logs /tmp/jr/twq.out, twq-other.out.
- CodeQL on #4832/#4793: 3 high "password hash" alerts, source createEvalOAuthAccountApp (test fixture) -> sha256 cache keys/HMAC. False positive; dismissing needs security_events (person). Not ci / required.
- ci / required passes on #4757..#4832 and #4793.
- evals+dashboard tsc 0 on every commit #4760..#4832.

## Status (written by the parent conversation, after the reset)
- PR44a getsentry/junior#4849: jr/test-integration-root-a 5bb3d3c69, base
  jr/test-integration-api-b. 80 simple root integration files (list in
  pr44a-files.txt, codemod scripts/mig/simple-testapp.py). combined = 5bb3d3c69.
- Next, PR44b: the other 44 root files. 8 were excluded from PR44a because
  they install through fixtures (useGitHubEvents, installTestSkills) or
  failed with testApp(): event-automation-blocking,
  event-automation-management, github-pull-request-snoozes,
  model-message-history, oauth-identity-link, turn-auth-gate,
  cache-warming-backfill, related-conversations. Plus 21 createApp files,
  6 own-install files, 9 useConfig/patchConfig files.
- Then component/cli (2 files), unit app-context-lifecycle, fixtures/slack-harness,
  junior-evals fixtures, dashboard, then delete installAppContext/getAppContext/
  installed and the setup-file install, then paired median vs main.

## 00:40Z
- PR45 #4861 jr/test-component-cli @736802887 (base root-b). PR46 #4862 jr/test-slack-harness @c01dc6e3c (base cli). combined -> c01dc6e3c.
- Lesson: never symlink node_modules into a git worktree; `pnpm exec` there runs install and relinks the main repo's node_modules into the worktree. Repaired by rewriting the links (find -lname '*wt-sh*').
- flow.cjs --only-get: leave testApp() reads alone (use when inserting getAppContext() args into calls).
- Next: evals (PR47): fixtures take app; eval tests get a per-test `app` test fixture; agent.ts passes its deployment appContext. Then dashboard, final delete.

## 01:15Z
- PR47 #4867 jr/test-evals-app @855765f62 (base slack-harness), 3 commits. combined -> 855765f62.
- evalapp.cjs: passes the `app` test fixture into eval fixture calls (handles test.for and file-scope helpers).
- Deferred to final delete: evals src/setup.ts, eval-egress.ts, snapshot-warmup.ts (+ tests/unit/snapshot-warmup.test.ts).
- Next: dashboard tests PR48 (7 files), then final delete.

## 01:35Z final delete design (PR50)
- PR48 #4870 jr/test-dashboard-app @b7b6f3bb9. PR49 jr/evals-infra-app @30281aa5a (eval egress/warmup/setup take the app).
- No reader of getAppContext remains after PR49 except the test fixtures. Final delete must handle:
  1. installTestAppContext inherits the installed config (buildTestAppContext `previous`). Probe: drop inheritance, run all suites; fix tests that need the patched config (pass config/options explicitly).
  2. release() closes contexts above (createApp apps that tests never close). ~40 test files call createApp without close. Without install they leak. Fix: close each createApp app in the test (onTestFinished(() => context.close())) or a fixture.
  3. patchConfig/useConfig/installTestSkills: drop install; bare calls with unused results -> delete them.
  4. createApp (src/app.ts) + withCliAppContext (src/cli/context.ts): drop install/restore.
  5. delete getAppContext/installAppContext/installed in src/app/context.ts; installFreshAppContext; integration-app-context-setup.ts + config entries; app-context-lifecycle unit test; app-config.test.ts installAppContext(undefined); scripts/acp-local-server.ts install.
  6. Rename installTestAppContext -> createTestAppContext? (it no longer installs). Hard cutover, ~45 files.
- 01:45Z: evals-infra commit (30281aa5a) did NOT get its own PR (stack order: dashboard then final delete). It goes into the final-delete PR, branch jr/app-context-delete on top of it. combined -> b7b6f3bb9 (#4870 top).
- 02:05Z jr/app-context-delete: 30281aa5a evals infra; 347baccb3 no config inheritance (heartbeat fix; probe showed only that test depended on it); 98aa96dca createTestApp + closeapp (testapp.cjs 72+6 files, closeapp.cjs 5 dynamic-import files, route-name-telemetry manual).
- Next C4: drop installs in createApp/withCliAppContext/config.ts/skill-dirs.ts/app-context.ts; rename installTestAppContext->createTestAppContext, installFreshAppContext->createFreshAppContext; delete getAppContext/installAppContext/installed; delete integration-app-context-setup + config entries; lifecycle/teardown tests; acp script; app-config.test.ts.
- 02:3xZ PR50 OPEN getsentry/junior#4876 jr/app-context-delete @f4fb08733 (base jr/test-dashboard-app), title without ! (getAppContext/installAppContext never exported from an @sentry/junior entry point). combined reset b7b6f3bb9 -> f4fb08733; #4793 draft, 0 review requests. PR tool rejects test/coverage lines in bodies.
- Next: CI on #4876 + #4793, then final-rebase.md.
- 02:4xZ final rebase started: OLD=a5e10b55b2 (stack base), target main e4c523f01 (67 commits, merge-tree shows 115 conflicting files). Stack chain 51 PRs in /tmp/jr/stack-chain.tsv, pre-rebase.txt saved. Method: local branches for all 51 at origin SHAs, `git rebase --update-refs origin/main` on jr/app-context-delete, rerere on. Do not push until CI at f4fb08733 reports.
- Rebase in progress (local, sandbox): todo 7/114 (63 picks + 51 update-refs). WIP pushed to jr/rebase-wip after each batch. Helpers: scripts/hunks.py (show hunks), res.py (resolve hunk N ours/theirs/both/@file), rbstep.sh (tsc + ast-grep-ignores + continue), regen-baselines.mjs (recount ast-grep baselines; needs node_modules/.bin on PATH, run from .git/ copy for yaml resolution). Recurring main renames: getSpaceLead->getSpaceRoot (@/chat/spaces/root), isLeadConversation->isSpaceRoot (tree-space), notLeadConversation->notSpaceRoot, leadConversationId->rootConversationId, inboxItemOwnerConversationId()->juniorInboxItems.ownerId. After pnpm install, rebuild junior-plugin-api (tsdown).
- FIXUP after rebase: a8f4e5cb9-equivalent commit 'Build core registrations from the app context' left JSDoc inline in assemblePrompt args (prompt.ts '/** From ... */ promptMode'); split onto own lines via fixup + autosquash.
- 02:50Z rebase state: stopped at cd2cd7e2 "ref(inbox): Pass the app context to Inbox plugin readers" (todo 23/114). Worktree/index reset to HEAD (rebased predecessor); jr/rebase-wip = HEAD.
  Redo plan: `git cherry-pick --no-commit REBASE_HEAD` (or `git diff HEAD REBASE_HEAD^ ...`), git checkout --conflict=diff3, auto.py, then:
  main #4859 stores the Inbox owner, so only subjectOwnerId (insert) still needs plugins. Keep main's owner.ts + thread app through pluginOwnerCases/subjectOwnerConversationId/subjectOwnerId.
  Then cascade: fixargs.py drops app args to callees that no longer take it; unusedapp.py removes app params this commit added only for owner reads. Watch TS2345/TS2739 positional errors and Parameters<typeof appendAndEnqueueInboundMessage>[1] wrappers in session-stop.ts (index shifts). search-filters.ts (new in cd2cd7e2) needs InboxItemOwnerKind from main's store.ts types.
  Later stack commits that widen a removed app param will hit DELETE-WINS in auto.py: re-add the param by hand (tsc "Cannot find name 'app'").
- CI at f4fb08733 (pre-rebase): #4876 and #4793 ci / required pass.

## Final rebase log (04:15Z)
- Rebase of the stack onto main e4c523f01 is at pick 65/163 (ref(stores) conversation store readers).
- Main's new code that the rebase migrated by hand so far: `src/chat/spaces/root.ts` (getSpaceRoot takes app), `src/turn-steps/step-telemetry.ts` (deps carry app), `webhook-turn-engine-switch.test.ts`, main's deleted `src/api/objects/attach.ts` stays deleted.
- #4836's title-save wait still lives in `closeDb()` here; the final-delete pick moves it into the app's `close()`.
- New resolvers: `dropapp.py` (main dropped the app arg; take theirs minus it), `widen.py` (widen a narrow app Pick), `transplant.py`.
- 05:00Z, pick 97 (79e3c0a6, delete closeDb/getStateAdapter): `closeDb()` is gone. #4836's wait for in-flight title saves now lives only in the app's `close()` in `packages/junior/src/app/context.ts` (it settles `conversationTitles` before it closes the SQL pool). Main's new tests that closed the pool or state in `afterEach` (`list-automation-runs`, `webhook-turn-engine-switch`) drop that hook, because the test app context closes per test. Main's new `getStateAdapter()` test callers use `getAppContext().state`.
- rbstep.sh now keeps files that main deleted (status DU) deleted. rbfix.sh commits a stopped pick and amends only at an exec gate.
- ~05:30Z: #4719 got a merge_conflict event. Its head 12b883c97 still descends from base jr/db-opt-in a9b583759 (both unchanged since before the rebase), so the conflict is with main through the GitHub stack (base main), which the rebase in progress fixes. Main has moved again: origin/main 6ccb3aebb is 9 commits past e4c523f01, so final-rebase step 4 (repeat 1–3) applies after this rebase.
- Picks 103 (831437e1, fixtures take the app) and 109 (10023905, component tests read testApp()): main's new tests moved to the new fixture shapes: createTurnHarness/createAgent/finishRun take the app first (fixtureapp.py), harness.withAppQueue(app) returns an app instead of running a callback (appqueue.py), closeConversationFixture is gone. addparam.py no longer adds app params to test helpers; fixargs.py and dropapp.py treat testApp() as an app arg.
- ~06:25Z, pick 126/163 (f6197f0e). The picks that move tests to testApp()/fixture apps (103–126) conflict with main only where main dropped the app arg in front of `.sql.db()` (#4859 Inbox store). dupapp.py and dropapp.py resolve those now, and rbstep/rbauto run them. fixtureapp.py also rewrites getAppContext() to the app that tsc finds in scope. Main's new tests that used `installTestSkills` cleanups take `.remove`. jr/rebase-wip is pushed at pick 125.
- ~06:45Z, pick 130 (51adc840): main rewrote `tests/integration/turn-auth-gate.test.ts` and moved its helpers into `fixtures/turn-sign-in.ts`, so this pick keeps main's file, which still uses getAppContext(). final-rebase step 1 (gate grep) must migrate it and `turn-sign-in.ts`. The TOKMERGE output left token-spaced lines (`( ) .`, ` ; `). Run oxfmt on every changed file before tsc.
- ~07:00Z, pick 147 (074b39db, evals harnesses take the app): guardian-harness.ts keeps theirs' `guardianHarness(testApp)` shape with main's new arm and core-tool decision block, and passes testApp() to reviewGuardianProposal. The exec gate checks only packages/junior, so junior-evals does not typecheck mid-stack. At this pick it fails in main's new guardian files (guardian-tools, guardian-design-arms, guardian-slack-setup, the core-tool-facts and pull-request-maintenance evals still import `guardianEvals`) and in fixture/insert.ts and fixture/items.ts (the Inbox app arg). After the rebase: typecheck junior-evals and the dashboard at every stack branch head, and fix each one with a fixup into the commit that broke it, before any push.

### 2026-12-01 ~08:00Z — final rebase, pick 162 (getter delete)
- The tscloop cascade at the delete pick inserted `app` wherever a name `app` was in scope, including Hono apps, and `getAppContext()` where no app was. Its output was dropped.
- New approach: a commit before the delete, "ref(app): Thread the app through main's new getter callers", made at 57e066a7a while the getter still exists. Main's new code (Guardian call facts, agent Guardian, sign-in fixture paths, ingress Slack facts, Inbox inserts after #4859, automation delivery targets, list-runs, skills) read the app through `getAppContext()` after earlier resolutions. Each now takes it from its caller.
  - `ToolActionReviewContext` gets `app` (plugin Guardian hooks read their facts with it); `guardianAppDeps(app, id)` returns it.
  - `insertInboxItem(app, db, input)` again: main's #4859 stores the owner, but `subjectOwnerId(app)` reads the plugin registry.
  - Slack ingress reads the author's profile, so `appendCoreInboundMessage` and its callers (the Turn lifecycle, agent updates, enqueue paths) take `slackUsers`.
  - Scripts: scripts/srcthread.py (hand edits), widenloop.sh + addkey.py (Pick widening; widen.py reads a class method as the function above it, so loadTurnStart is restored by hand), full diff in scripts/thread-wip.patch.
- Found while testing: tests/integration/api/conversations/status.test.ts fails at 57e066a7a already (`afterEach is not defined`): a rebase resolution dropped its import. Fix with a fixup into the commit that dropped it.
- 08:02Z: the rebase onto main e4c523f01 is finished (163/163, --update-refs). jr/app-context-delete = 25fbc5d01; the new commit 6e390aba4 "Thread the app through main's new getter callers" sits before the delete. Backup: jr/rebase-wip = 25fbc5d01.
  - Gate grep over packages is empty. tsc passes for junior and the dashboard at the top. Tests touched by the two commits pass (62 files), except status.test.ts (`afterEach` import dropped by an earlier resolution; fixup pending).
  - junior-evals at the top: 15 errors (evals-top-errors.txt): main's guardian-tools/arms/ablation/slack-setup, core-tool-facts and pull-request-maintenance evals, fixture/items.ts. createAgentGuardian(app, ...) and createGuardianActionReviewer(app, ...) need the eval app.
  - Next: per-branch-head tsc for junior, evals, dashboard (fixup into the breaking commit, autosquash), then rebase onto 6ccb3aebb and final-rebase.sh steps 1–3, then push the stack with --force-with-lease.
- 08:07Z: the one junior-evals error at the first heads (`publicTeams` not in `LinearPluginOptions`) came from a stale packages/junior-linear/dist build, not the stack: main e4c523f01 has `publicTeams` in the plugin source. Rebuilt with `pnpm --filter @sentry/junior-linear build`. Heads checked before the rebuild (db-opt-in … db-chat-inbox) need a recheck of evals only.
