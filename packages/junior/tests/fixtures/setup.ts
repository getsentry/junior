import { installTestClock } from "@sentry/junior-testing/clock";
import { afterEach, beforeEach, vi } from "vitest";
import * as Sentry from "@/chat/sentry";
import { resetAiEmulator } from "./ai-emulator-server";

const clock = installTestClock();

// Log context lives in Sentry scopes, which follow async work only after
// `Sentry.init`. `initSentry()` always calls it, even without a DSN.
if (!Sentry.getClient()) Sentry.init({ defaultIntegrations: false });

// `Date` starts each test file and each test at the start of the current
// real minute, then moves in real time. A test under a minute cannot cross a
// minute boundary by chance, and `Date` stays within a minute behind
// Postgres `now()`, never ahead. The clock keeps millisecond steps, so
// deadlines and timestamp order work as with the real clock.
// Fake timers from a test do not leak into the next test.
function startClock(): void {
  clock.set(Math.floor(clock.realNow() / 60_000) * 60_000);
}

startClock();

beforeEach(startClock);

afterEach(() => {
  vi.useRealTimers();
});

afterEach(resetAiEmulator);
