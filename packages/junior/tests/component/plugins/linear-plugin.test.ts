import { describe, expect, it } from "vitest";
import { linearPlugin } from "../../../../junior-linear/src/index.js";
import { serviceAccountAllows } from "@/chat/credentials/service-account";
import { parseInlinePluginManifest } from "@/chat/plugins/manifest";

describe("Linear plugin package", () => {
  it("lets the optional service account call reads and issue and comment saves", () => {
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
    ).toEqual(["save_issue", "save_comment"]);
    expect(serviceAccountAllows(manifest, { tool: "get_issue" })).toBe(true);
    expect(serviceAccountAllows(manifest, { tool: "save_issue" })).toBe(true);
    expect(serviceAccountAllows(manifest, { tool: "save_project" })).toBe(
      false,
    );
  });

  it("gives each team write the audience of its team", async () => {
    const registration = linearPlugin({
      publicTeams: ["PY"],
      reviewContext: "Issues in the Linear team PY are public.",
    });
    const tools = registration.hooks!.guardian!.tools!;
    const guardian = (tool: string, input: Record<string, unknown>) =>
      tools[tool]!(input, {} as never);
    const manifest = parseInlinePluginManifest(
      {
        ...registration.manifest,
        configKeys: registration.manifest.configKeys ?? [],
      },
      "/plugins/linear",
    );

    // The host's own text reaches Guardian unchanged.
    expect(manifest.reviewContext).toBe(
      "Issues in the Linear team PY are public.",
    );
    await expect(
      guardian("save_issue", { team: "PY", title: "x" }),
    ).resolves.toEqual({ target: "Linear team PY", audience: "world" });
    await expect(
      guardian("save_comment", { issueId: "WEB-12" }),
    ).resolves.toEqual({ target: "Linear team WEB", audience: "internal" });
    // A team name or a UUID could be a public team.
    await expect(
      guardian("save_issue", { team: "Python SDK", title: "x" }),
    ).resolves.toEqual({ target: "Linear Python SDK", audience: "world" });
    await expect(guardian("save_issue", { id: "6f1c-uuid" })).resolves.toEqual({
      target: "Linear 6f1c-uuid",
      audience: "world",
    });
    // A move gets the audience of the team it lands on.
    await expect(
      guardian("save_issue", { id: "WEB-12", team: "PY" }),
    ).resolves.toEqual({ target: "Linear team PY", audience: "world" });
    // A read has no entry, so it keeps the manifest default.
    expect(Object.keys(tools)).toEqual(["save_issue", "save_comment"]);
  });

  it("gives a write that names an issue by UUID the team Junior read", async () => {
    const entries = new Map<string, unknown>();
    const cache = {
      async get(key: string) {
        return entries.get(key);
      },
      async update(
        key: string,
        next: (current: unknown) => { value: unknown } | undefined,
      ) {
        const entry = next(entries.get(key));
        if (entry) entries.set(key, entry.value);
      },
    };
    const registration = linearPlugin({ publicTeams: ["PY"] });
    const read = (issue: { id?: string; uuid: string }) =>
      registration.hooks!.afterMcpTool!({
        cache,
        tool: { name: "get_issue", arguments: { id: issue.uuid } },
        // Hosted MCP returns the issue as JSON text, without a URL when
        // the call asks for some fields.
        result: { content: [{ type: "text", text: JSON.stringify(issue) }] },
      } as never);
    const comment = (issueId: string) =>
      registration.hooks!.guardian!.tools!["save_comment"]!(
        { issueId, body: "x" },
        { cache } as never,
      );
    const internal = "b1036ed8-4f46-43c8-89ac-01f666447012";
    const synced = "995c4942-ca1a-4c30-b908-145acc70bcbb";

    await read({ id: "JS-4254", uuid: internal });
    await read({ id: "PY-7", uuid: synced });

    await expect(comment(internal)).resolves.toEqual({
      target: "Linear team JS",
      audience: "internal",
    });
    await expect(comment(synced)).resolves.toEqual({
      target: "Linear team PY",
      audience: "world",
    });
    // An issue that Junior did not read could be in any team.
    const unread = "2fc32f18-ed2c-44cf-881b-9c57cbba04b6";
    await expect(comment(unread)).resolves.toEqual({
      target: `Linear ${unread}`,
      audience: "world",
    });
    // A result without its key names no team, so Junior learns none.
    const keyless = "6a108f80-65eb-4c91-be9a-426b7c10ec17";
    await read({ uuid: keyless });
    await expect(comment(keyless)).resolves.toEqual({
      target: `Linear ${keyless}`,
      audience: "world",
    });
  });

  it("tells Guardian the public teams when the host gives no text", () => {
    expect(
      linearPlugin({ publicTeams: ["SDK", "DOCS"] }).manifest.reviewContext,
    ).toBe(
      "Issues in the Linear teams SDK and DOCS sync to public GitHub repositories. Other teams are internal.",
    );
    expect(linearPlugin().manifest.reviewContext).toBeUndefined();
  });
});
