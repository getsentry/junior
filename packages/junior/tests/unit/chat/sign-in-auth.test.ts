import { describe, expect, it } from "vitest";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

describe("allowed domains", () => {
  it("reads JUNIOR_ALLOWED_DOMAINS as a JSON array or comma separated values", () => {
    let configured = useConfig(testApp(), {
      signIn: { allowedDomains: '["Sentry.io", "example.com"]' },
    });
    expect(configured.config.trust.allowedDomains).toEqual([
      "sentry.io",
      "example.com",
    ]);

    configured = useConfig(configured, {
      signIn: { allowedDomains: " sentry.io, example.com,SENTRY.io " },
    });
    expect(configured.config.trust.allowedDomains).toEqual([
      "sentry.io",
      "example.com",
    ]);
  });

  it("prefers the createApp option over the env list", () => {
    const configured = useConfig(testApp(), {
      signIn: { allowedDomains: "example.com" },
      trust: { allowedDomains: ["Sentry.io"] },
    });
    expect(configured.config.trust.allowedDomains).toEqual(["sentry.io"]);
  });

  it("does not parse the env list when the createApp option is set", () => {
    const configured = useConfig(testApp(), {
      signIn: { allowedDomains: "[1]" },
      trust: { allowedDomains: ["Sentry.io"] },
    });
    expect(configured.config.trust.allowedDomains).toEqual(["sentry.io"]);
  });

  it("rejects an env list that is not a JSON string array", () => {
    expect(() =>
      useConfig(testApp(), { signIn: { allowedDomains: "[1]" } }),
    ).toThrow("JUNIOR_ALLOWED_DOMAINS must be a JSON string array");
  });
});
