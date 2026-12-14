import { describe, expect, it, vi } from "vitest";
import { createTestAppContext } from "../../fixtures/app-context";
import { fakeVercelSandboxProvider } from "../../fixtures/vercel-sandbox";

const STARTED_AT = new Date("2026-01-01T00:00:00Z");

// A Vercel Sandbox whose session started at STARTED_AT with this timeout.
function vercelSandbox(status: string, timeout: number) {
  const session = {
    createdAt: STARTED_AT,
    extendTimeout: vi.fn(async () => {}),
    startedAt: STARTED_AT,
    status,
    timeout,
  };
  const get = vi.fn();
  get.mockResolvedValue({ currentSession: () => session });
  const app = createTestAppContext({
    sandboxProvider: fakeVercelSandboxProvider({ create: vi.fn(), get }),
  });
  return { get, provider: app.sandboxProvider, session };
}

describe("keepRunningUntil on Vercel", () => {
  it("moves a running sandbox's deadline only as far as asked", async () => {
    const { get, provider, session } = vercelSandbox("running", 60_000);
    const untilMs = STARTED_AT.getTime() + 10 * 60_000;
    expect(await provider.keepRunningUntil({ name: "sbx", untilMs })).toBe(
      true,
    );
    expect(get).toHaveBeenCalledWith(
      expect.objectContaining({ name: "sbx", resume: false }),
    );
    expect(session.extendTimeout).toHaveBeenCalledWith(9 * 60_000);

    // A deadline already past `untilMs` stays.
    session.extendTimeout.mockClear();
    session.timeout = 20 * 60_000;
    expect(await provider.keepRunningUntil({ name: "sbx", untilMs })).toBe(
      true,
    );
    expect(session.extendTimeout).not.toHaveBeenCalled();
  });

  it("leaves a stopped sandbox stopped", async () => {
    const { provider, session } = vercelSandbox("stopped", 60_000);
    expect(
      await provider.keepRunningUntil({ name: "sbx", untilMs: Date.now() }),
    ).toBe(false);
    expect(session.extendTimeout).not.toHaveBeenCalled();
  });
});
