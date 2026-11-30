# Reviewer "Read these" hunk lists for #4718–#4728

Parent-agent messages from the event log, quoted exactly. Seq 13373 has the full lists for #4718–#4728. No second message with the #4718–#4728 lists was found. Seq 16565 is the only other parent message that adds a "Read these" line.

## Seq 13373 (user_message)

````text
<parent-agent-task>
Here are the reviewer's non-mechanical hunk lists for #4718–#4728, for the combined PR's "Read these" section. You don't need to read agent:366a8fd60d2e6796770932c1228a84d1. Line numbers come from the reviewed heads. Update them after the review fixes and replays, and add your own lists for #4729 onward the same way.

**#4718** (~140 lines)
- `tests/fixtures/postgres/setup.ts`, the whole file: per-test reset removed, diagnostics_channel counter, and an afterEach guard that throws on un-opted-in SQL
- `tests/fixtures/sql.ts:63-110`: `useDatabase()` resets the pool, truncates, and re-inserts the system Identity
- `integration-app-context-setup.ts:1-13`: integration and eval opt in before the context is installed

**#4719** (~110)
- `api/cached-report.ts:25-120`: `read` takes `app`, and the returned fn takes `{ app, waitUntil }`
- `api/conversations/{auto-archive,membership,read-position}.ts`: subqueries move to `QueryBuilder`
- `auto-archive.ts:401` `runAutoArchiveSweep(app, args)`, plus `handlers/auto-archive.ts:10` and `app.ts:967`
- `api/operation.ts:20` `ApiOperationServices.app`, plus `operations.ts:78-201` and `mcp/tools/api-operation.ts:29`

**#4722** (~95, breaking)
- `api/user-settings.ts:24-46`: `readUserSettings`/`updateUserSettings` take `app` first. Callers: `auto-archive.ts:436` and `junior-dashboard/src/app.ts:721,812-813`
- Route factory signatures: `createNotificationRoutes({agentName, app})`, `createGatewayProviderRoutes({app, warmed})`, and the others `({ app })`
- `api/acp/conversations.ts:84` plus `app.ts:716`, the ACP runtime (review fix 2)
- `people/card.ts:168-198`

**#4723** (~45)
- `objects/link-types.ts:10-13,43,61,68`: `ObjectLinkApp` is the first arg to `canView`/`prefetch`/`resolve`
- `objects/resolve.ts:126-171,211-305`
- `web-page/resolve.ts:143-172`

**#4724** (~35)
- `spaces/store.ts:37-100` and `spaces/tree-space.ts:17-46`: the `QueryBuilder` swap
- `plugins/hooks/tools.ts:216`: the `replaceSlackMentions` wrapper
- `tests/component/events/event-automation-match-data.test.ts:131-134`: the module spy becomes `vi.spyOn(sql,"db")`

**#4726** (~12)
- `inbox-items/access.ts:52-230`
- `agent-dispatch/context.ts:125` and `plugins/started-task-runner.ts:55`: `db: () => app.sql.db()` stays lazy

**#4727** (~45)
- `runtime/turn-execution.ts:55`: the lifecycle default is removed. Callers: `app/services.ts:75`, `paused-turn.ts:340`, and the fixtures
- `conversations/turn-lifecycle.ts:101-115,291-298` and `conversation-turn.ts:184-188`
- `paused-turn.ts:262` → `resume-identity.ts:1-122`, a pure move
- `no-host-globals-baseline.yml` (review fix 1)

**#4728**: none, all mechanical.

The reviewer's verdict: #4724, #4726 and #4728 are safe to approve on CI and ratchets alone. #4723 needs a skim. Put that line in the "Read these" section too.
</parent-agent-task>
````

## Seq 16565 (user_message)

````text
<parent-agent-task>
The `conversation-work-queue-consumer.test.ts` case is fine: a `let configured` inside the test, passed as `() => configured`, is caller-held, not fixture state. Keep it, and give it one line in the "Read these" list. #4793 shows CONFLICTING again at 9bec0ff7a. That's a draft-only conflict, so don't rebase for it. Still open from my last message: the `turn-wake-queue.test.ts` "acknowledges a changed message without running it" assertion failure that made #4792's `ci / required` red at a479460ab. Check it against main, then fix it in the PR that caused it or show that it's flaky, and watch whether it comes back on #4796 (9bec0ff7a), whose CI is still pending.
</parent-agent-task>
````
