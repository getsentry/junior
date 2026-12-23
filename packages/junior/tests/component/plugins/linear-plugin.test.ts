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
    expect(manifest.mcp?.guardian).toEqual({ audience: "internal" });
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
      guardian("save_comment", { issueId: "WEB-12", parentId: "c1" }),
    ).resolves.toEqual({ target: "Linear team WEB", audience: "internal" });
    await expect(
      guardian("save_comment", { issueId: "PY-7", parentId: "c1" }),
    ).resolves.toEqual({ target: "Linear team PY", audience: "world" });
    await expect(guardian("save_comment", { id: "c1" })).resolves.toEqual({
      target: "Linear",
      audience: "world",
    });
    await expect(guardian("save_issue", { id: "6f1c-uuid" })).resolves.toEqual({
      target: "Linear 6f1c-uuid",
      audience: "world",
    });
    await expect(
      guardian("save_issue", { id: "WEB-12", team: "PY" }),
    ).resolves.toEqual({ target: "Linear team PY", audience: "world" });
    await expect(guardian("SubmitPullRequestReview", {})).resolves.toEqual({
      target: "Linear",
      audience: "world",
    });
  });

  it("counts a team that it cannot find as internal when no team is public", async () => {
    const tools = linearPlugin().hooks!.guardian!.tools!;
    const cache = { get: async () => undefined };
    const guardian = (tool: string, input: Record<string, unknown>) =>
      tools[tool]!(input, { cache } as never);
    const uuid = "b1036ed8-4f46-43c8-89ac-01f666447012";

    await expect(
      guardian("save_issue", { team: "Platform", title: "x" }),
    ).resolves.toEqual({ target: "Linear Platform", audience: "internal" });
    await expect(
      guardian("save_issue", { id: uuid, title: "x" }),
    ).resolves.toEqual({ target: `Linear ${uuid}`, audience: "internal" });
    await expect(
      guardian("PostComment", {
        target: { type: "PullRequest", id: "any" },
        body: "x",
      }),
    ).resolves.toEqual({ target: "Linear PullRequest any", audience: "world" });
  });

  it("counts a new comment thread as internal, also on a public team's issue", async () => {
    const tools = linearPlugin({ publicTeams: ["PY"] }).hooks!.guardian!.tools!;
    const newThread = {
      target: "a new comment thread in Linear, which does not sync to GitHub",
      audience: "internal",
    };

    await expect(
      tools["save_comment"]!({ issueId: "PY-7", body: "x" }, {} as never),
    ).resolves.toEqual(newThread);
    await expect(
      tools["PostComment"]!(
        { target: { type: "Issue", id: "any" }, body: "x" },
        {} as never,
      ),
    ).resolves.toEqual(newThread);
    await expect(
      tools["PostComment"]!(
        { target: { type: "PullRequest", id: "any" }, body: "x" },
        {} as never,
      ),
    ).resolves.toEqual({ target: "Linear PullRequest any", audience: "world" });
  });

  it("gives a write that names an issue by UUID, or a team by name, the team Junior read", async () => {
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
    const read = (issue: { id?: string; uuid: string; team?: string }) =>
      registration.hooks!.afterMcpTool!({
        cache,
        tool: { name: "get_issue", arguments: { id: issue.uuid } },
        result: { content: [{ type: "text", text: JSON.stringify(issue) }] },
      } as never);
    const guardian = (tool: string, input: Record<string, unknown>) =>
      registration.hooks!.guardian!.tools![tool]!(input, { cache } as never);
    const update = (id: string) => guardian("save_issue", { id, title: "x" });
    const create = (team: string) =>
      guardian("save_issue", { team, title: "x" });
    const internal = "b1036ed8-4f46-43c8-89ac-01f666447012";
    const synced = "995c4942-ca1a-4c30-b908-145acc70bcbb";

    await read({ id: "JS-4254", uuid: internal, team: "Web SDK" });
    await read({ id: "PY-7", uuid: synced, team: "Python SDK" });

    for (const write of [update(internal), create("Web SDK")]) {
      await expect(write).resolves.toEqual({
        target: "Linear team JS",
        audience: "internal",
      });
    }
    for (const write of [update(synced), create("python sdk")]) {
      await expect(write).resolves.toEqual({
        target: "Linear team PY",
        audience: "world",
      });
    }
    const unread = "2fc32f18-ed2c-44cf-881b-9c57cbba04b6";
    await expect(update(unread)).resolves.toEqual({
      target: `Linear ${unread}`,
      audience: "world",
    });
    await expect(create("Billing")).resolves.toEqual({
      target: "Linear Billing",
      audience: "world",
    });
    const keyless = "6a108f80-65eb-4c91-be9a-426b7c10ec17";
    await read({ uuid: keyless });
    await expect(update(keyless)).resolves.toEqual({
      target: `Linear ${keyless}`,
      audience: "world",
    });
  });

  it("tells Guardian the public teams when the host gives no text", () => {
    expect(
      linearPlugin({ publicTeams: ["SDK", "DOCS"] }).manifest.reviewContext,
    ).toBe(
      "Issues in the Linear teams SDK and DOCS sync to public GitHub repositories: their titles, their descriptions, and the replies in their synced comment thread. The rest of Linear is internal.",
    );
    expect(linearPlugin().manifest.reviewContext).toBeUndefined();
  });
});
