import { getAppContext } from "@/app/context";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAppContext } from "../fixtures/app-context";

const { sandboxEgressProxyMock } = vi.hoisted(() => ({
  sandboxEgressProxyMock: vi.fn(async () => new Response("ok")),
}));

vi.mock("@/handlers/sandbox-egress-proxy", () => ({
  ALL: sandboxEgressProxyMock,
  isSandboxEgressRequest: () => true,
}));

useAppContext();

afterEach(() => {
  sandboxEgressProxyMock.mockClear();
  vi.resetModules();
});

describe("sandbox egress route trace config", () => {
  it("passes configured egress trace domains to sandbox egress routes", async () => {
    const { normalizeSandboxEgressTracePropagationDomains } =
      await import("@/chat/sandbox/egress/tracing");
    const { handleSandboxEgressRoute } =
      await import("@/handlers/sandbox-egress-route");

    const app = getAppContext();
    const response = await handleSandboxEgressRoute(
      app,
      new Request("https://junior.example.com/proxied"),
      normalizeSandboxEgressTracePropagationDomains(["*.SENTRY.IO"]),
      vi.fn(async () => undefined),
    );

    expect(response?.status).toBe(200);
    expect(sandboxEgressProxyMock).toHaveBeenCalledWith(
      app,
      expect.any(Request),
      {
        tracePropagation: { domains: ["*.sentry.io"] },
      },
    );
  });
});
