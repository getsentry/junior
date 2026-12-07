import { describe, expect, it } from "vitest";
import { guardianPluginFacts } from "@/chat/guardian/policy";

describe("Guardian destination facts", () => {
  it("states which domains get each plugin's Sandbox credential", () => {
    const facts = guardianPluginFacts([
      {
        name: "acme",
        displayName: "Acme",
        description: "Acme API",
        configKeys: [],
        reviewContext: "The Docs space is public.",
        credentials: {
          type: "oauth-bearer",
          domains: ["api.acme.test", "uploads.acme.test"],
          authTokenEnv: "ACME_TOKEN",
        },
      },
      {
        name: "plain",
        displayName: "Plain",
        description: "No credential",
        configKeys: [],
      },
    ]);

    expect(facts).toEqual([
      { plugin: "acme", text: "The Docs space is public." },
      {
        plugin: "acme",
        text: expect.stringContaining(
          "`$ACME_TOKEN` in the Sandbox holds a placeholder. The runtime adds the real credential only to Sandbox requests to `api.acme.test`, `uploads.acme.test`",
        ),
      },
    ]);
  });
});
