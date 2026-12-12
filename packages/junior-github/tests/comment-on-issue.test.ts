import type {
  PluginPublicImages,
  PluginWorkOwner,
} from "@sentry/junior-plugin-api";
import { bindPluginTool } from "@sentry/junior-testing/plugin-tool";
import { describe, expect, it, vi } from "vitest";
import { createGitHubTools } from "../src/tools";
import { gitHubCommentOnIssueTool } from "../src/tools/comment-on-issue";
import { createGitHubUpdateIssueCommentTool } from "../src/tools/update-issue-comment";

const log = { error() {}, info() {}, warn() {} };

// The person that Junior works for, with a linked GitHub account.
const requester: PluginWorkOwner = {
  kind: "person",
  user: {
    email: "requester@example.com",
    id: "user-requester",
    identities: [
      {
        handle: "Requester",
        id: "identity-github",
        provider: "github",
        providerSubjectId: "1001",
      },
    ],
  },
};

function toolContext(response?: Response) {
  const fetch = vi.fn(
    async () =>
      response ??
      new Response(
        JSON.stringify({
          id: 99,
          html_url:
            "https://github.com/getsentry/junior/issues/2888#issuecomment-99",
        }),
        { status: 201 },
      ),
  );
  return {
    fetch,
    tool: bindPluginTool(gitHubCommentOnIssueTool, {
      egress: { fetch },
      log,
      resolveWorkOwner: async () => requester,
    }),
  };
}

describe("commentOnIssue", () => {
  it("posts an issue comment", async () => {
    const { fetch, tool } = toolContext();

    await expect(
      tool.execute?.(
        { repo: "getsentry/junior", issue: 2888, body: "Concerns below." },
        { toolCallId: "comment" },
      ),
    ).resolves.toEqual({
      target: "commentOnIssue",
      repo: "getsentry/junior",
      number: 2888,
      comment_id: 99,
      url: "https://github.com/getsentry/junior/issues/2888#issuecomment-99",
    });

    const call = fetch.mock.calls[0]?.[0];
    expect(call).toMatchObject({
      operation: "github.issue.comment.create",
      provider: "github",
    });
    expect(call?.request.method).toBe("POST");
    expect(call?.request.url).toBe(
      "https://api.github.com/repos/getsentry/junior/issues/2888/comments",
    );
    await expect(call?.request.clone().json()).resolves.toEqual({
      body: "Concerns below.\n\n<!-- junior-request-attribution:start -->\nvia @Requester.\n<!-- junior-request-attribution:end -->",
    });
  });

  it("returns GitHub validation errors to the agent", async () => {
    const { tool } = toolContext(
      new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
    );

    await expect(
      tool.execute?.(
        { repo: "getsentry/junior", issue: 2888, body: "Concerns below." },
        { toolCallId: "missing" },
      ),
    ).rejects.toThrow("GitHub issue comment failed with HTTP 404: Not Found");
  });
});

const BOT_EMAIL = "123+junior[bot]@users.noreply.github.com";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

function updateContext(responses: Response[]) {
  const pending = [...responses];
  const fetch = vi.fn(async () => {
    const next = pending.shift();
    if (!next) throw new Error("unexpected GitHub request");
    return next;
  });
  return {
    fetch,
    tool: bindPluginTool(createGitHubUpdateIssueCommentTool(BOT_EMAIL), {
      egress: { fetch },
      log,
      resolveWorkOwner: async () => requester,
    }),
  };
}

describe("updateIssueComment", () => {
  it("replaces the body of a comment the bot posted", async () => {
    const { fetch, tool } = updateContext([
      json({
        body: "- [ ] Reproduced\n\n<!-- junior-request-attribution:start -->\nvia @First.\n<!-- junior-request-attribution:end -->",
        user: { id: 123 },
      }),
      json({
        id: 99,
        html_url:
          "https://github.com/getsentry/junior/issues/2888#issuecomment-99",
      }),
    ]);

    await expect(
      tool.execute?.(
        { repo: "getsentry/junior", comment_id: 99, body: "- [x] Reproduced" },
        { toolCallId: "update" },
      ),
    ).resolves.toEqual({
      target: "updateIssueComment",
      repo: "getsentry/junior",
      comment_id: 99,
      url: "https://github.com/getsentry/junior/issues/2888#issuecomment-99",
    });

    const update = fetch.mock.calls[1]?.[0];
    expect(update).toMatchObject({
      operation: "github.issue.comment.update",
      provider: "github",
    });
    expect(update?.request.method).toBe("PATCH");
    expect(update?.request.url).toBe(
      "https://api.github.com/repos/getsentry/junior/issues/comments/99",
    );
    // The edit keeps the requester that the comment named, and adds this one.
    await expect(update?.request.clone().json()).resolves.toEqual({
      body: "- [x] Reproduced\n\n<!-- junior-request-attribution:start -->\nvia @First, @Requester.\n<!-- junior-request-attribution:end -->",
    });
  });

  it("refuses comments by other users without writing", async () => {
    const { fetch, tool } = updateContext([json({ user: { id: 456 } })]);

    await expect(
      tool.execute?.(
        { repo: "getsentry/junior", comment_id: 99, body: "Edited." },
        { toolCallId: "other" },
      ),
    ).rejects.toThrow("This bot can only edit issue comments it posted.");
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pluginCommentOnIssue(input: {
  files?: Record<string, Uint8Array>;
  publicImages?: PluginPublicImages | false;
}) {
  const fetch = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          id: 99,
          html_url:
            "https://github.com/getsentry/junior/issues/2888#issuecomment-99",
        }),
        { status: 201 },
      ),
  );
  const published: Uint8Array[] = [];
  const publicImages: PluginPublicImages = {
    async publishImage({ body }) {
      published.push(body);
      return {
        url: `https://junior.test/public/files/${published.length}.png`,
      };
    },
    async unpublishImage() {},
  };
  const images = input.publicImages ?? publicImages;
  const tool = bindPluginTool(
    createGitHubTools({
      appIdEnv: "GITHUB_APP_ID",
      installationIdEnv: "GITHUB_INSTALLATION_ID",
      privateKeyEnv: "GITHUB_APP_PRIVATE_KEY",
    })["commentOnIssue"],
    {
      egress: { fetch },
      log,
      resolveWorkOwner: async () => requester,
      sandbox: {
        readFile: async (path: string) => input.files?.[path] ?? null,
      },
      users: { replaceSlackMentions: async <T>(value: T) => value },
      ...(images ? { publicImages: images } : undefined),
    } as any,
  );
  const post = (body: string) =>
    tool.execute(
      { repo: "getsentry/junior", issue: 2888, body },
      { toolCallId: "comment" },
    );
  const sentBody = async () => {
    const request = fetch.mock.calls[0]?.[0] as
      | { request: Request }
      | undefined;
    const json = (await request?.request.clone().json()) as { body: string };
    return json.body.split("\n\n<!-- junior-request-attribution")[0];
  };
  return { fetch, post, published, sentBody };
}

describe("GitHub text images", () => {
  it("publishes each sandbox image once and leaves other images as written", async () => {
    const github = pluginCommentOnIssue({
      files: { "/tmp/before.png": PNG, "/tmp/after.png": PNG },
    });

    await github.post(
      [
        '![before](/tmp/before.png) ![after](</tmp/after.png> "After")',
        "![again](/tmp/before.png) ![web](https://example.com/web.png)",
        "`![code](/tmp/missing.png)`",
      ].join("\n"),
    );

    expect(github.published).toEqual([PNG, PNG]);
    await expect(github.sentBody()).resolves.toBe(
      [
        '![before](https://junior.test/public/files/1.png) ![after](<https://junior.test/public/files/2.png> "After")',
        "![again](https://junior.test/public/files/1.png) ![web](https://example.com/web.png)",
        "`![code](/tmp/missing.png)`",
      ].join("\n"),
    );
  });

  it("fails on a missing sandbox image before it publishes or posts", async () => {
    const github = pluginCommentOnIssue({ files: { "/tmp/shot.png": PNG } });

    await expect(
      github.post("![shot](/tmp/shot.png) ![gone](/tmp/gone.png)"),
    ).rejects.toThrow(
      "No sandbox file at /tmp/gone.png, so the image cannot be embedded.",
    );
    expect(github.published).toEqual([]);
    expect(github.fetch).not.toHaveBeenCalled();
  });

  it("stops serving the images it published when another publish fails", async () => {
    let calls = 0;
    const unpublished: string[] = [];
    const github = pluginCommentOnIssue({
      files: { "/tmp/a.png": PNG, "/tmp/b.png": PNG },
      publicImages: {
        async publishImage() {
          calls += 1;
          if (calls === 2) throw new Error("store down");
          return { url: "https://junior.test/public/files/a.png" };
        },
        async unpublishImage(url) {
          unpublished.push(url);
        },
      },
    });

    await expect(
      github.post("![a](/tmp/a.png) ![b](/tmp/b.png)"),
    ).rejects.toThrow("store down");
    expect(unpublished).toEqual(["https://junior.test/public/files/a.png"]);
    expect(github.fetch).not.toHaveBeenCalled();
  });

  it("refuses a sandbox image when the install cannot publish images", async () => {
    const github = pluginCommentOnIssue({
      files: { "/tmp/shot.png": PNG },
      publicImages: false,
    });

    await expect(github.post("![shot](/tmp/shot.png)")).rejects.toThrow(
      "This install cannot publish public images",
    );
    expect(github.fetch).not.toHaveBeenCalled();
  });
});
