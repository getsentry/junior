import { describe, expect, it } from "vitest";
import { linearPlugin } from "../../../../junior-linear/src/index.js";
import { parseInlinePluginManifest } from "@/chat/plugins/manifest";

describe("Linear plugin package", () => {
  it("trusts Linear's read-only marks and lists only the issue and comment writes of both tool sets", () => {
    const registration = linearPlugin();
    const manifest = parseInlinePluginManifest(
      {
        ...registration.manifest,
        configKeys: registration.manifest.configKeys ?? [],
      },
      "/plugins/linear",
    );

    expect(manifest.accounts?.userOAuth).toBeUndefined();
    expect(manifest.mcp?.trustReadOnlyHints).toBe(true);
    expect(manifest.mcp?.guardian?.skipReview).toBeUndefined();
    expect(manifest.accounts?.serviceAccount?.tools).toEqual([
      "save_issue",
      "save_comment",
      "CreateIssue",
      "UpdateIssue",
      "PostComment",
    ]);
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

    expect(manifest.reviewContext).toBe(
      "Issues in the Linear team PY are public.",
    );
    await expect(
      guardian("save_issue", { team: "PY", title: "x" }),
    ).resolves.toEqual({ target: "Linear team PY", audience: "world" });
    await expect(
      guardian("save_comment", { issueId: "WEB-12" }),
    ).resolves.toEqual({ target: "Linear team WEB", audience: "internal" });
    await expect(
      guardian("save_issue", { team: "Python SDK", title: "x" }),
    ).resolves.toEqual({ target: "Linear Python SDK", audience: "world" });
    await expect(guardian("save_issue", { id: "6f1c-uuid" })).resolves.toEqual({
      target: "Linear 6f1c-uuid",
      audience: "world",
    });
    await expect(
      guardian("save_issue", { id: "WEB-12", team: "PY" }),
    ).resolves.toEqual({ target: "Linear team PY", audience: "world" });
    expect(Object.keys(tools)).toEqual([
      "save_issue",
      "save_comment",
      "CreateIssue",
      "UpdateIssue",
      "PostComment",
    ]);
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
    const unread = "2fc32f18-ed2c-44cf-881b-9c57cbba04b6";
    await expect(comment(unread)).resolves.toEqual({
      target: `Linear ${unread}`,
      audience: "world",
    });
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
