import { describe, expect, it } from "vitest";
import { linearPlugin } from "../../../../junior-linear/src/index.js";
import { serviceAccountAllows } from "@/chat/credentials/service-account";
import { parseInlinePluginManifest } from "@/chat/plugins/manifest";

describe("Linear plugin package", () => {
  it("lets the optional service account call only read tools", () => {
    const registration = linearPlugin();
    const manifest = parseInlinePluginManifest(
      {
        ...registration.manifest,
        configKeys: registration.manifest.configKeys ?? [],
      },
      "/plugins/linear",
    );

    const tools = manifest.accounts?.serviceAccount?.tools ?? [];
    expect(manifest.accounts?.userOAuth).toBeUndefined();
    expect(
      tools.filter((tool) => !/^(get|list|search|extract)_/.test(tool)),
    ).toEqual([]);
    expect(serviceAccountAllows(manifest, { tool: "get_issue" })).toBe(true);
    expect(serviceAccountAllows(manifest, { tool: "save_issue" })).toBe(false);
  });

  it("gives each team write the audience of its team", async () => {
    const registration = linearPlugin({
      publicTeams: ["PY"],
      reviewContext: "Issues in the Linear team PY are public.",
    });
    const tools = registration.hooks!.guardian!.tools!;
    // The person's Linear login knows the teams by name.
    const teams: Record<string, string> = { "Python SDK": "PY", Web: "WEB" };
    const lookups: unknown[] = [];
    const ctx = {
      viewerMcp: {
        async callTool(call: { arguments?: Record<string, unknown> }) {
          lookups.push(call);
          const key = teams[String(call.arguments?.["query"])];
          return key
            ? {
                status: "success" as const,
                content: [
                  { type: "text" as const, text: JSON.stringify({ key }) },
                ],
              }
            : { status: "error" as const, message: "Team not found" };
        },
      },
    };
    const guardian = (tool: string, input: Record<string, unknown>) =>
      tools[tool]!(input, ctx as never);
    const manifest = parseInlinePluginManifest(
      {
        ...registration.manifest,
        configKeys: registration.manifest.configKeys ?? [],
      },
      "/plugins/linear",
    );

    // The host's own text reaches the current Guardian unchanged.
    expect(manifest.reviewContext).toBe(
      "Issues in the Linear team PY are public.",
    );
    await expect(
      guardian("save_issue", { team: "PY", title: "x" }),
    ).resolves.toEqual({ target: "Linear team PY", audience: "world" });
    await expect(
      guardian("save_comment", { issueId: "WEB-12" }),
    ).resolves.toEqual({ target: "Linear team WEB", audience: "internal" });
    // Linear names the key of a team named by name.
    await expect(
      guardian("save_issue", { team: "Python SDK", title: "x" }),
    ).resolves.toEqual({ target: "Linear team PY", audience: "world" });
    await expect(
      guardian("save_issue", { team: "Web", title: "x" }),
    ).resolves.toEqual({ target: "Linear team WEB", audience: "internal" });
    // A team that Linear does not name, or an issue UUID, could be a public
    // team.
    await expect(
      guardian("save_issue", { team: "Docs", title: "x" }),
    ).resolves.toEqual({ target: "Linear Docs", audience: "world" });
    await expect(guardian("save_issue", { id: "6f1c-uuid" })).resolves.toEqual({
      target: "Linear 6f1c-uuid",
      audience: "world",
    });
    expect(lookups).toEqual([
      { name: "get_team", arguments: { query: "Python SDK" } },
      { name: "get_team", arguments: { query: "Web" } },
      { name: "get_team", arguments: { query: "Docs" } },
    ]);
    // A move gets the audience of the team it lands on.
    await expect(
      guardian("save_issue", { id: "WEB-12", team: "PY" }),
    ).resolves.toEqual({ target: "Linear team PY", audience: "world" });
    // A read has no entry, so it keeps the manifest default.
    expect(Object.keys(tools)).toEqual(["save_issue", "save_comment"]);
  });

  it("tells the current Guardian the public teams when the host gives no text", () => {
    expect(
      linearPlugin({ publicTeams: ["SDK", "DOCS"] }).manifest.reviewContext,
    ).toBe(
      "Issues in the Linear teams SDK and DOCS sync to public GitHub repositories. Other teams are internal.",
    );
    expect(linearPlugin().manifest.reviewContext).toBeUndefined();
  });
});
