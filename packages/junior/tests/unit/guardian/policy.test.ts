import { describe, expect, it } from "vitest";
import { guardianPluginFacts } from "@/chat/guardian/policy";
import { sandboxFacts } from "@/chat/guardian/sandbox-facts";
import { parsePluginManifest } from "@/chat/plugins/manifest";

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

describe("Guardian sandbox facts", () => {
  const yaml = [
    "name: pager",
    "display-name: Pager",
    "description: Pager API",
    "domains:",
    "  - api.pager.test",
    "domains-audience: internal",
    "api-headers:",
    "  Authorization: Token token=${PAGER_KEY}",
    "env-vars:",
    "  PAGER_KEY:",
  ].join("\n");

  it("gives a plugin's domains the audience that its manifest declares", () => {
    const plain = parsePluginManifest(
      yaml
        .replace("name: pager", "name: plain")
        .replace("domains-audience: internal\n", ""),
      "/plugins/plain",
    );

    expect(
      sandboxFacts([parsePluginManifest(yaml, "/plugins/pager"), plain], [])
        .hosts,
    ).toEqual([{ domains: ["api.pager.test"], audience: "internal" }]);
  });

  it("lets an install take the audience back", () => {
    const manifest = parsePluginManifest(yaml, "/plugins/pager", {
      manifests: { pager: { domainsAudience: null } },
    });

    expect(sandboxFacts([manifest], []).hosts).toEqual([]);
  });
});
