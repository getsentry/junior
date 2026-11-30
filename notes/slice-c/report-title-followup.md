## Follow-up 1: test cleanup waits on background title generation

### Claim

When a test ends, the app context's `close()` waits for background title generation. In my local full integration runs, those waits add up to 45–58 s per run, on main and on the stack alike.

The title wait does not cause the thread-input timeouts. A 20-run paired A/B on #4731/#4732 showed 0 timeouts, and the leftover-work probe did not confirm a cause.

Two corrections to the brief, from the evidence:
- **It is not about 20% of the job's wall time.** The 45–58 s is summed across the parallel workers. Vitest's summed test time in the same local runs is about 630 s, so the wait is about 8–9% of test time. The wall-clock share is smaller, and I have not measured it.
- **CI likely waits less.** Locally, the unmocked title requests reach the live AI Gateway and succeed in 0.5–1.0 s. The sandbox's egress likely adds a real credential. In GitHub Actions the same request probably fails fast with the fake key (`test-gateway-key`, `vitest.config.ts:11`). A 401 round trip from here took 0.07–0.14 s. So the CI share is likely smaller than the local one. One CI run with the same close-timing logging would settle it.

The root cause is the same in both places. Tests that do not assert titles still start a real title model call, and cleanup waits for it.

### Evidence (file:line)

The close path, at stack commits 2846d17ba and 23f044944 (main 0368058c4 in brackets):
- `packages/junior/src/app/context.ts:62` [:56]: `close()` awaits `Promise.allSettled(conversationTitles.values())` before it closes state and SQL.
- `packages/junior/tests/fixtures/app-context.ts:117`: `onTestFinished(() => release(...))`. `:133` calls `await context.close()`, and `:147` calls `await current.close()` for contexts that `createApp` built in the test.

The title work that close awaits:
- `packages/junior/src/chat/conversations/messages.ts:141` (23f044944) [:123 on main, :132 at 2846d17ba]: `persistConversationMessages` calls `scheduleConversationTitle` after each durable transcript write.
- `packages/junior/src/chat/services/conversation-title.ts`: `scheduleConversationTitle` (:212 at 23f044944, :217 at 2846d17ba, [:198]) starts `ensureConversationTitle` as fire-and-forget. That function stores the promise with `titles.set(...)` (:58 at 23f044944, :63 at 2846d17ba, [:55]).
- The same file then calls `generateShortTitle` (:161 at 23f044944, :166 at 2846d17ba, [:147]). That is `completeText`, a model call to `https://ai-gateway.vercel.sh/v1/messages`.

Why the request is not mocked:
- `packages/junior/tests/msw/server.ts:27-30`: an unhandled request is allowed through when `allowsLiveTestHttpHost` accepts its host.
- `packages/junior-testing/src/http/allow-list.ts:11` and `:18`: `vercel.sh` and `.vercel.sh` are on the live-host allow-list. So `ai-gateway.vercel.sh` passes through unless a test calls `mockTitleModel` (`tests/fixtures/title-model.ts`).

### How I measured it

All the logging was temporary and is reverted. Nothing was committed.
1. **Close timing:** in `createAppContext`'s `close` (`src/app/context.ts:60-64`), I logged the title wait, the state close and the SQL close for each close over 300 ms. That was 2 full integration runs each on main 0368058c4 (worktree `/tmp/jr/wt-main`) and on the stack at 2846d17ba. Logs are `/tmp/jr/dbg-{main,stack}-{1,2}.log`.

   | Run | Slow closes | Title wait sum | Max | State + SQL close |
   | --- | --- | --- | --- | --- |
   | main 1 | 82 | 48.0 s | 1.4 s | 0–1 ms |
   | main 2 | 96 | 58.6 s | 3.4 s | 0–1 ms |
   | stack 1 | 80 | 45.4 s | 1.0 s | 0–1 ms |
   | stack 2 | 82 | 51.4 s | 1.7 s | 0–1 ms |

2. **Per-title timing:** on 23f044944, I timed `getPluginConversationTitleContext` and `generateShortTitle` in `ensureConversationTitleOnce`. Over `thread-input.test.ts` and `slack/watched-message-behavior.test.ts` (29 tests), the context took 0–2 ms and the model call 0.6–1.35 s. All calls returned a generated title. Log: `/tmp/jr/jrtitle.log`.
3. **Network:** a temporary fetch probe in `tests/fixtures/setup.ts`, run on `thread-input.test.ts`, saw 9 passthrough `POST https://ai-gateway.vercel.sh/v1/messages?beta=true` requests return 200 in 0.48–1.03 s. In the same run, 8 `.../v4/ai/language-model` requests returned 401 in 0.06–0.08 s. Log: `/tmp/jr/jrfetch.log`.

### Fix (one line)

Make title generation owned, cancellable work: the app keeps an `AbortController` with each in-flight title, and `close()` aborts those titles before it waits for them. This fits the code. `generateShortTitle` already takes a `signal` and calls `throwIfAborted` (`src/chat/services/short-title.ts:76-79`, `:85`, `:115`, `:119`). Production keeps its titles, because the queue worker hands the title promise to `waitUntil` through `settleConversationTitleWork` (`src/chat/task-execution/vercel-callback.ts:150`), not through `close()`. An app option that turns titles off would need a flag in each test that doesn't assert titles. Abort-on-close needs no test changes. A test asserts its titles before cleanup starts, so aborting at close cannot change what it asserts.

A related gap for the same PR or a separate one: the live-host allow-list lets unmocked AI Gateway calls leave the test process (`allow-list.ts:11`, `:18`). That is why local runs make real model calls.
