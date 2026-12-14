import { describe, expect, it, vi } from "vitest";
import { createTestAppContext } from "../../fixtures/app-context";
import { fakeVercelSandboxProvider } from "../../fixtures/vercel-sandbox";

const INTERACTIVE_PORT = 26661;

// A resumed Vercel Sandbox that exposes port 3000 and lists Vercel's
// interactive shell port among its routes.
function resumedVercelSandbox() {
  const session = {
    createdAt: new Date(),
    domain: (port: number) => `https://sb-${port}.vercel.run`,
    interactivePort: INTERACTIVE_PORT,
    routes: [
      { port: INTERACTIVE_PORT, subdomain: "sb-shell", url: "" },
      { port: 3000, subdomain: "sb-3000", url: "" },
    ],
    runCommand: vi.fn(async () => ({
      exitCode: 0,
      stderr: async () => "",
      stdout: async () => "",
    })),
    sessionId: "session-1",
    startedAt: new Date(),
    status: "running",
    timeout: 60_000,
  };
  const sandbox = {
    currentSession: () => session,
    name: "sbx",
    persistent: true,
    update: vi.fn(async () => {}),
  };
  const app = createTestAppContext({
    sandboxProvider: fakeVercelSandboxProvider({
      create: vi.fn(),
      get: vi.fn().mockResolvedValue(sandbox),
    }),
  });
  return { provider: app.sandboxProvider, sandbox };
}

describe("Vercel sandbox previews", () => {
  it("leave out the interactive shell port", async () => {
    const { provider, sandbox } = resumedVercelSandbox();
    const session = await provider.getSession({ name: "sbx" });

    expect(session.previewUrls?.()).toEqual(["https://sb-3000.vercel.run"]);
    expect(await session.createPreview?.(5173)).toBe(
      "https://sb-5173.vercel.run",
    );
    expect(sandbox.update).toHaveBeenCalledWith({ ports: [3000, 5173] });
  });
});
