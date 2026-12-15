import { installTestClock } from "@sentry/junior-testing/clock";
import { afterEach, beforeEach, vi } from "vitest";
import * as Sentry from "@/chat/sentry";
import { resetAiEmulator } from "./ai-emulator-server";

const clock = installTestClock();

if (!Sentry.getClient()) Sentry.init({ defaultIntegrations: false });

function startClock(): void {
  clock.set(Math.floor(clock.realNow() / 60_000) * 60_000);
}

startClock();

beforeEach(startClock);

afterEach(() => {
  vi.useRealTimers();
});

afterEach(resetAiEmulator);
