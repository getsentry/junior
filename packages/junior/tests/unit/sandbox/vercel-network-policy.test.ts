import { describe, expect, it } from "vitest";
import { toVercelNetworkPolicy } from "@/chat/sandbox/egress/vercel";
import { useConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext({
  options: {
    deployment: { configuredBaseUrl: "https://junior.example.com" },
  },
});

const FORWARD_URL =
  "https://junior.example.com/api/internal/sandbox-egress/signed-token";

describe("toVercelNetworkPolicy", () => {
  it("forwards credentialed domains and transforms trace domains", () => {
    expect(
      toVercelNetworkPolicy(testApp(), {
        credentialEgress: {
          credentialToken: "signed-token",
          domains: ["us.sentry.io", "sentry.io"],
        },
        traceHeaders: {
          domains: ["*.example.com"],
          headers: { "sentry-trace": "trace-span-1" },
        },
      }),
    ).toEqual({
      allow: {
        "*": [],
        "*.example.com": [
          { transform: [{ headers: { "sentry-trace": "trace-span-1" } }] },
        ],
        "sentry.io": [{ forwardURL: FORWARD_URL }],
        "us.sentry.io": [{ forwardURL: FORWARD_URL }],
      },
    });
  });

  it("keeps every other domain open", () => {
    expect(toVercelNetworkPolicy(testApp(), "allow-all")).toBe("allow-all");
    expect(toVercelNetworkPolicy(testApp(), {})).toEqual({
      allow: { "*": [] },
    });
  });

  it("fails without a public callback URL for credentialed domains", () => {
    const configured = useConfig(
      testApp(),
      {},
      {
        JUNIOR_BASE_URL: undefined,
        VERCEL_PROJECT_PRODUCTION_URL: undefined,
        VERCEL_URL: undefined,
      },
    );

    expect(() =>
      toVercelNetworkPolicy(configured, {
        credentialEgress: {
          credentialToken: "signed-token",
          domains: ["sentry.io"],
        },
      }),
    ).toThrow("Cannot determine base URL for sandbox credential egress");
  });
});
