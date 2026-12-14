/**
 * The 5 s windows that debounce GitHub plugin tasks. GitHub sends one
 * webhook per suite, review, or comment, and a burst on one pull request or
 * commit comes within seconds, so the starts in one window share a task.
 */

const WINDOW_SECONDS = 5;

/**
 * The task key and delay of a start at `nowMs`. Starts in one window share
 * the key, and the task runs 5 s after the window ends, so every start in
 * the window waits at least 5 s for GitHub to show its change.
 */
export function gitHubTaskWindow(
  key: string,
  nowMs: number,
): { delaySeconds: number; key: string } {
  const windowMs = WINDOW_SECONDS * 1000;
  const window = Math.floor(nowMs / windowMs);
  const untilWindowEndMs = (window + 1) * windowMs - nowMs;
  return {
    delaySeconds: Math.ceil(untilWindowEndMs / 1000) + WINDOW_SECONDS,
    key: `${key}:${window}`,
  };
}
