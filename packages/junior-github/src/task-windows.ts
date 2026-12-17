const WINDOW_SECONDS = 5;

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
