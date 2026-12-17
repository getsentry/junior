import { beforeEach, vi } from "vitest";

export function useMainTurnEngine(): void {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_TURN_ENGINE", "main");
  });
}
