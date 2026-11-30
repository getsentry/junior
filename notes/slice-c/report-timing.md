## thread-input timing: main vs stack

Main = 0368058c4 (the stack's merge base), worktree /tmp/jr/wt-main. Stack = jr/chat-config-delete 2846d17ba. Local sandbox, runs one after another.

| Run | File | main (3 runs) | stack (3 runs) |
| --- | --- | --- | --- |
| Alone | thread-input.test.ts | 10.8 / 10.3 / 10.0 s | 12.5* / 10.6 / 9.9 s |
| Alone | thread-input-stop.test.ts | 7.1 / 7.1 / 6.5 s | 12.1* / 6.1 / 6.1 s |
| Full integration | thread-input.test.ts | 9.9 / 9.6 / 8.7 s | 10.7 / 10.2 / 19.5** s |
| Full integration | thread-input-stop.test.ts | 6.8 / 5.3 / 6.6 s | 5.8 / 5.2 / 7.2 s |
| Full integration | wall time | 237 / 224 / 213 s | 238 / 219 / 219 s |

\* First run after a branch switch, so the transform cache was cold.
\*\* "recovers a person's Turn…" failed: the onTestFinished hook that closes the test's app context hit the 10 s hook timeout. The test body took about 0.4 s.

Sum of per-file times in the full runs (medians): main 617 s, stack 615 s.

Local full-run failures, all timeouts under load:
- main: 2 of 5 runs failed (scheduled-automation-tools 5 s test timeout, heartbeat-timers 5 s test timeout).
- stack: 2 of 5 runs failed (scheduled-automation-tools 5 s test timeout; thread-input "recovers…" 10 s hook timeout).

CI `test / junior integration` per-file times (thread-input / thread-input-stop):
- main 0368058c4 4.5 / 2.7 s, ada2eecaa 2.8 / 1.7 s, d396cfbbf 3.1 / 2.0 s, 5a2c7d1f9 3.4 / 2.0 s.
- stack #4742 3.3 / 2.2 s, #4748 3.6 / 2.2 s, #4749 2.9 / 1.7 s, #4750 3.3 / 2.3 s, #4757 3.2 / 2.0 s, #4760 3.1 / 2.5 s, #4761 3.3 / 2.0 s, #4763 2.9 / 1.9 s, #4765 3.3 / 2.3 s, #4766 3.1 / 1.9 s. None of these runs failed a thread-input test.

Where the close time goes: I timed each app-context close (temporary instrumentation, reverted). Closes over 300 ms in 2 full runs each: main 82 and 96 (title wait sum 48.0 s and 58.6 s, max 1.4 s and 3.4 s); stack 80 and 82 (sum 45.4 s and 51.4 s, max 1.0 s and 1.7 s). Almost all of the slow close time is the wait for background title work (`conversationTitles`). The state and SQL closes take 0–1 ms. The title path changed only by parameters in the stack.

Result: I found no slowdown that the stack causes. Run alone and in CI, the times match. In the local full runs, thread-input.test.ts was about 1 s slower on the stack (10.2–10.7 s vs 8.7–9.9 s, not counting the failed run), but the whole suite was not, and the slow close time (the title wait) was lower on the stack. On this path the stack adds no context builds, DB work, or polling: the thread-input diff only adds `app` arguments. The timeouts come from full-suite load, and main has them at the same rate. One cascade is real but older than the stack: the integration project runs with `isolate: false`, so a release that times out keeps running after the hook and then installs `undefined`. The next file in that worker then fails with "No app context is installed" (seen once: child-agent-concurrency after thread-input). `tests/fixtures/app-context.ts` is the same on main. The PR that deletes `installAppContext` removes this path.
