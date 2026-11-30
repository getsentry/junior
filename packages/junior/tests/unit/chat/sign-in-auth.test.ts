import { describe, expect, it } from "vitest";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";
import { getAppContext } from "@/app/context";

useAppContext();

describe("allowed domains", () => {
  it("reads JUNIOR_ALLOWED_DOMAINS as a JSON array or comma separated values", () => {
    useConfig(getAppContext(), {
      signIn: { allowedDomains: '["Sentry.io", "example.com"]' },
    });
    expect(getAppContext().config.trust.allowedDomains).toEqual([
      "sentry.io",
      "example.com",
    ]);

    useConfig(getAppContext(), {
      signIn: { allowedDomains: " sentry.io, example.com,SENTRY.io " },
    });
    expect(getAppContext().config.trust.allowedDomains).toEqual([
      "sentry.io",
      "example.com",
    ]);
  });

  it("prefers the createApp option over the env list", () => {
    useConfig(getAppContext(), {
      signIn: { allowedDomains: "example.com" },
      trust: { allowedDomains: ["Sentry.io"] },
    });
    expect(getAppContext().config.trust.allowedDomains).toEqual(["sentry.io"]);
  });

  it("does not parse the env list when the createApp option is set", () => {
    useConfig(getAppContext(), {
      signIn: { allowedDomains: "[1]" },
      trust: { allowedDomains: ["Sentry.io"] },
    });
    expect(getAppContext().config.trust.allowedDomains).toEqual(["sentry.io"]);
  });

  it("rejects an env list that is not a JSON string array", () => {
    expect(() =>
      useConfig(getAppContext(), { signIn: { allowedDomains: "[1]" } }),
    ).toThrow("JUNIOR_ALLOWED_DOMAINS must be a JSON string array");
  });
});
