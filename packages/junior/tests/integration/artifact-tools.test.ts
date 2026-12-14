import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { artifactFileKey } from "@/artifacts/upload";
import { readThreadDetail } from "@/threads/detail";
import {
  juniorArtifactPreviews,
  juniorArtifacts,
  juniorArtifactVersions,
} from "@/db/schema/artifacts";
import { juniorUsers } from "@/db/schema/users";
import type { AgentPrompt, AgentStep } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import { createEngineFixture } from "../fixtures/engine";
import { testViewer } from "../fixtures/user";

const testApp = useAppContext();

const THREAD_TS = "1712345.000200";
const CHECKOUT = "/vercel/sandbox/repos/junior-artifacts";
const REPOSITORY = "https://git.example.com/acme/artifacts";
const ORIGIN = "git@git.example.com:Acme/Artifacts.git";
const VIEWER = "alice@example.com";

type Args = Record<string, unknown>;

function call(name: string, args: Args | ((prompt: AgentPrompt) => Args)) {
  return {
    text: "",
    toolCalls: [{ name, arguments: args }],
  } satisfies AgentStep;
}

function catalogCall(name: string, args: () => Args): AgentStep {
  return call("executeTool", () => ({ tool_name: name, arguments: args() }));
}

function lastResult(prompt: AgentPrompt): Record<string, unknown> {
  const content = prompt.messages.at(-1)?.content;
  const block = Array.isArray(content)
    ? content.find((part) => part["type"] === "tool_result")
    : undefined;
  return JSON.parse(String(block?.["content"]));
}

function toolResults(prompts: readonly AgentPrompt[]): unknown[] {
  return prompts.slice(1).flatMap((prompt) => {
    const content = prompt.messages.at(-1)?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((block) =>
      block["type"] === "tool_result" ? [block["content"]] : [],
    );
  });
}

const DEV_SERVER = [
  "const http = require('node:http');",
  "http.createServer((req, res) => {",
  "  const ok = req.headers['x-junior-preview-secret'] === process.env.JUNIOR_PREVIEW_SECRET",
  "    && process.env.JUNIOR_DASHBOARD_ORIGIN === 'https://junior.example.com';",
  "  res.statusCode = ok ? 200 : 403;",
  "  res.end(process.env.JUNIOR_PREVIEW_HOST);",
  "}).listen(5173, '127.0.0.1');",
  "setTimeout(() => process.exit(0), 30000).unref();",
].join("\n");

const NEW_SCRIPT = [
  "const fs = require('node:fs');",
  "const [slug, ...rest] = process.argv.slice(2);",
  "const flag = (name) => rest[rest.indexOf(`--${name}`) + 1];",
  "fs.mkdirSync(`artifacts/${slug}`, { recursive: true });",
  "fs.writeFileSync(`artifacts/${slug}/index.html`, `<title>${flag('title')}</title>`);",
  "fs.writeFileSync(`artifacts/${slug}/owner.txt`, flag('owner'));",
].join("\n");

function checkoutScript(
  origin = ORIGIN,
  bare = "/vercel/sandbox/origin.git",
): string {
  const build =
    "mkdir -p dist/assets && cp artifacts/*/index.html dist/ && echo 'run()' > dist/assets/index-1a2b.js";
  return [
    "set -e",
    `git init -q --bare -b main ${bare}`,
    `git init -q -b main ${CHECKOUT}`,
    `cd ${CHECKOUT}`,
    "git config user.email ada@example.com && git config user.name Ada",
    "cat > package.json <<'JSON'",
    JSON.stringify({
      private: true,
      scripts: {
        "build:publish": build,
        "check:publish": "echo checking && test ! -e FAIL",
        "dev:preview": "node dev-server.cjs",
        new: "node new.cjs",
      },
    }),
    "JSON",
    "cat > dev-server.cjs <<'JS'",
    DEV_SERVER,
    "JS",
    "cat > new.cjs <<'JS'",
    NEW_SCRIPT,
    "JS",
    "printf 'dist\\nnode_modules\\n' > .gitignore",
    "pnpm install --silent",
    "git add -A && git commit -qm framework",
    `git remote add origin ${origin}`,
    `bare=${bare}`,
    `git config "url.$bare.insteadOf" ${origin}`,
    "git push -q origin main",
    "git remote set-head origin main",
  ].join("\n");
}

function editPage(slug: () => string, title: string) {
  return call("bash", () => ({
    command: `cd ${CHECKOUT} && echo '<title>${title}</title>' > artifacts/${slug()}/index.html`,
  }));
}

const stopDevServer = call("bash", () => ({
  command: 'read -r pid < /tmp/jr/artifact-preview.pid && kill -- "-$pid"',
}));

const identity = defineJuniorPlugin({
  manifest: {
    name: "identity",
    displayName: "Identity",
    description: "Git identity for commands",
  },
  hooks: {
    commandEnv({ env }) {
      for (const role of ["AUTHOR", "COMMITTER"]) {
        env.set(`GIT_${role}_NAME`, "Hook Bot");
        env.set(`GIT_${role}_EMAIL`, "hook@example.com");
      }
    },
  },
});

const createCall = catalogCall("createArtifact", () => ({
  name: "Ingest latency!",
  title: "Ingest latency",
  description: "How long ingest takes.",
  path: CHECKOUT,
}));

describe("artifact tools", { timeout: 60_000 }, () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function createFixture(
    plugins?: Parameters<typeof createEngineFixture>[0]["plugins"],
  ) {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.com");
    vi.stubEnv("JUNIOR_ARTIFACTS_DOMAIN", "artifacts.test");
    vi.stubEnv("JUNIOR_ARTIFACTS_REPOSITORY", REPOSITORY);
    return await createEngineFixture({
      engine: "core",
      ...(plugins ? { plugins } : undefined),
    });
  }

  it("creates, publishes, and unpublishes an artifact", async () => {
    const fixture = await createFixture();
    let created = "";
    const slug = () => created;
    const frameworkChange = [
      "git clone -q /vercel/sandbox/origin.git /vercel/sandbox/other",
      "cd /vercel/sandbox/other",
      "git config user.email bo@example.com && git config user.name Bo",
      "echo v2 > framework.txt && git add -A && git commit -qm 'Framework v2'",
      "git push -q origin main",
    ].join(" && ");
    fixture.model.reply(
      call("bash", () => ({ command: checkoutScript() })),
      createCall,
      call("bash", (prompt) => {
        created = String(lastResult(prompt)["slug"]);
        return {
          command: `cd ${CHECKOUT} && git branch --show-current && cat artifacts/${created}/owner.txt`,
        };
      }),
      editPage(slug, "Ingest latency"),
      catalogCall("publishArtifact", () => ({
        slug: created,
        path: CHECKOUT,
        message: "First draft",
      })),
      call("bash", () => ({ command: frameworkChange })),
      editPage(slug, "Ingest latency v2"),
      catalogCall("publishArtifact", () => ({
        slug: created,
        path: CHECKOUT,
        message: "Add the chart",
      })),
      stopDevServer,
      catalogCall("unpublishArtifact", () => ({ slug: created })),
      call("bash", () => ({
        command: `git -C /vercel/sandbox/origin.git show artifact/${created}:framework.txt`,
      })),
      "Done.",
    );

    await fixture.mention({ text: "Make an artifact.", ts: THREAD_TS });
    await fixture.drain();

    expect(created).toMatch(/^ingest-latency-[a-z0-9]{4}$/);
    const results = toolResults(fixture.model.agentPrompts()).map((result) =>
      typeof result === "string" && result.startsWith("{")
        ? JSON.parse(result)
        : result,
    );
    const [, first, branch, , published, , , second, , unpublished, merged] =
      results;
    expect(first).toEqual({
      branch: `artifact/${created}`,
      directory: `artifacts/${created}`,
      objectCards: [
        expect.objectContaining({
          key: `artifact-preview:${created}`,
          subject: { id: created, kind: "artifact_preview" },
          title: "Ingest latency",
          url: `https://dev--${created}.artifacts.test/`,
        }),
      ],
      preview_url: `https://dev--${created}.artifacts.test/`,
      slug: created,
      url: `https://${created}.artifacts.test/`,
    });
    const [shownBranch, owner] = String(branch.stdout).trim().split("\n");
    expect(shownBranch).toBe(`artifact/${created}`);
    expect(owner).toBe("Test User");
    expect(published).toEqual({
      commit_sha: expect.stringMatching(/^[0-9a-f]{40}$/),
      files: 2,
      objectCards: [
        expect.objectContaining({
          key: `artifact:${created}`,
          objectType: "web_page",
          plugin: "junior",
          subject: { id: created, kind: "artifact" },
          title: "Ingest latency",
          url: `https://${created}.artifacts.test/`,
        }),
      ],
      slug: created,
      url: `https://${created}.artifacts.test/`,
    });
    expect(second).toEqual(
      expect.objectContaining({
        commit_sha: expect.stringMatching(/^[0-9a-f]{40}$/),
      }),
    );
    expect(unpublished).toEqual({ published: false, slug: created });
    expect(merged.stdout).toContain("v2");

    const db = testApp().sql.db();
    const [artifact] = await db
      .select()
      .from(juniorArtifacts)
      .where(eq(juniorArtifacts.slug, created));
    expect(artifact?.ownerUserId).toEqual(expect.any(String));
    const versions = await db
      .select()
      .from(juniorArtifactVersions)
      .where(eq(juniorArtifactVersions.slug, created));
    expect(versions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commitSha: published.commit_sha,
          message: "First draft",
          published: false,
        }),
        expect.objectContaining({
          commitSha: second.commit_sha,
          message: "Add the chart",
          published: false,
        }),
      ]),
    );
    const firstVersion = versions.find(
      (version) => version.commitSha === published.commit_sha,
    );
    const index = firstVersion!.manifest["index.html"]!;
    const stored = await fixture.attachmentStorage.get(
      artifactFileKey(created, index.sha256),
    );
    expect(await new Response(stored).text()).toBe(
      "<title>Ingest latency</title>\n",
    );
  });

  it("lets a person in the Thread pick the published version, and only the owner unpublish", async () => {
    const fixture = await createFixture();
    let created = "";
    fixture.model.reply(
      call("bash", () => ({ command: checkoutScript() })),
      createCall,
      call("bash", (prompt) => {
        created = String(lastResult(prompt)["slug"]);
        return { command: "true" };
      }),
      editPage(() => created, "Ingest latency"),
      catalogCall("publishArtifact", () => ({
        slug: created,
        path: CHECKOUT,
        message: "init",
      })),
      editPage(() => created, "Ingest latency chart"),
      catalogCall("publishArtifact", () => ({
        slug: created,
        path: CHECKOUT,
        message: "Add the chart",
      })),
      stopDevServer,
      "Done.",
    );
    await fixture.mention({ text: "Make an artifact.", ts: THREAD_TS });
    await fixture.drain();

    const db = testApp().sql.db();
    const conversationId = fixture.conversationId(THREAD_TS);
    await fixture.webJoin(conversationId);
    const base = `/api/artifacts/${created}`;
    const post = (path: string) =>
      fixture.dashboardRequest(VIEWER, `${base}${path}`, { method: "POST" });

    const listed = await (
      await fixture.dashboardRequest(VIEWER, `${base}/versions`)
    ).json();
    const [second, first] = listed.versions;
    expect(listed).toEqual({
      canPublish: true,
      canUnpublish: false,
      draftSavedAt: null,
      publish: null,
      versions: [
        {
          commitSha: expect.stringMatching(/^[0-9a-f]{40}$/),
          createdAt: expect.any(String),
          message: "Add the chart",
          published: true,
          url: `https://${created}.artifacts.test/`,
        },
        expect.objectContaining({ message: "init", published: false }),
      ],
    });
    expect(first.url).toBe(
      `https://${first.commitSha.slice(0, 7)}--${created}.artifacts.test/`,
    );
    const restored = await post(`/versions/${first.commitSha}/publish`);
    expect(await restored.json()).toEqual({
      publishedCommitSha: first.commitSha,
    });
    const published = await db
      .select({
        commitSha: juniorArtifactVersions.commitSha,
        published: juniorArtifactVersions.published,
      })
      .from(juniorArtifactVersions)
      .where(eq(juniorArtifactVersions.slug, created));
    expect(published).toEqual(
      expect.arrayContaining([
        { commitSha: first.commitSha, published: true },
        { commitSha: second.commitSha, published: false },
      ]),
    );
    await expect(post(`/versions/${"c".repeat(40)}/publish`)).rejects.toThrow(
      /returned 409/,
    );

    await expect(post("/unpublish")).rejects.toThrow(/returned 403/);
    const [viewer] = await db
      .select({ id: juniorUsers.id })
      .from(juniorUsers)
      .where(eq(juniorUsers.primaryEmailNormalized, VIEWER));
    await db
      .update(juniorArtifacts)
      .set({ ownerUserId: viewer!.id })
      .where(eq(juniorArtifacts.slug, created));
    expect(await (await post("/unpublish")).json()).toEqual({
      publishedCommitSha: null,
    });
  });

  it("starts a dev preview of the checkout, and a viewer starts it again", async () => {
    const fixture = await createFixture();
    let created = "";
    fixture.model.reply(
      call("bash", () => ({ command: checkoutScript() })),
      createCall,
      call("bash", (prompt) => {
        created = String(lastResult(prompt)["slug"]);
        return {
          command: `cd ${CHECKOUT} && echo '<title>Ingest latency dev</title>' > artifacts/${created}/index.html`,
        };
      }),
      catalogCall("openArtifactPreview", () => ({
        slug: created,
        path: CHECKOUT,
      })),
      stopDevServer,
      "Done.",
    );
    await fixture.mention({ text: "Preview an artifact.", ts: THREAD_TS });
    await fixture.drain();

    const results = toolResults(fixture.model.agentPrompts()).map((result) =>
      typeof result === "string" ? JSON.parse(result) : result,
    );
    expect(results[3]).toEqual({
      objectCards: [
        expect.objectContaining({
          key: `artifact-preview:${created}`,
          subject: { id: created, kind: "artifact_preview" },
          title: "Ingest latency dev",
          url: `https://dev--${created}.artifacts.test/`,
        }),
      ],
      slug: created,
      url: `https://dev--${created}.artifacts.test/`,
    });
    const [preview] = await testApp()
      .sql.db()
      .select()
      .from(juniorArtifactPreviews)
      .where(eq(juniorArtifactPreviews.slug, created));
    expect(preview?.upstreamUrl).toMatch(/-5173\.preview\.localhost$/);
    expect(preview?.checkoutPath).toBe(CHECKOUT);
    await fixture.webJoin(fixture.conversationId(THREAD_TS));
    const detail = await readThreadDetail(
      testApp(),
      fixture.conversationId(THREAD_TS),
      { viewer: testViewer(VIEWER) },
    );
    expect(detail?.annotations).toContainEqual(
      expect.objectContaining({
        key: `artifact-preview:${created}`,
        subject: { id: created, kind: "artifact_preview" },
      }),
    );
    const path = `/api/artifacts/${created}/preview`;
    const status = async () =>
      await (await fixture.dashboardRequest(VIEWER, path)).json();
    expect(await status()).toEqual({ status: "stopped" });
    const start = await fixture.dashboardRequest(VIEWER, `${path}/start`, {
      method: "POST",
    });
    expect(await start.json()).toEqual({ status: "starting" });
    await expect
      .poll(status, { timeout: 15_000 })
      .toEqual({ status: "running" });
    const again = await fixture.dashboardRequest(VIEWER, `${path}/start`, {
      method: "POST",
    });
    expect(await again.json()).toEqual({ status: "running" });

    fixture.model.reply(stopDevServer, "Done.");
    await fixture.mention({
      text: "Stop the preview.",
      ts: "1712345.000300",
      threadTs: THREAD_TS,
    });
    await fixture.drain();
  });

  it("works in a shallow clone of main, and commits as the plugin's git identity", async () => {
    const fixture = await createFixture([identity]);
    const fresh = "/vercel/sandbox/fresh";
    let created = "";
    const pushAndCloneMain = () =>
      [
        `cd ${CHECKOUT}`,
        "git add -A && git commit -qm page",
        `git push -q origin HEAD:refs/heads/artifact/${created}`,
        "git switch -q main && echo v2 > framework.txt",
        "git add -A && git commit -qm 'Framework v2' && git push -q origin main",
        "bare=file://$(echo /vercel/sandbox/origin.git)",
        `git clone -q --depth 1 --single-branch "$bare" ${fresh}`,
        `cd ${fresh} && git remote set-url origin ${ORIGIN}`,
        `git config "url.$bare.insteadOf" ${ORIGIN}`,
      ].join(" && ");
    fixture.model.reply(
      call("bash", () => ({ command: checkoutScript() })),
      createCall,
      call("bash", (prompt) => {
        created = String(lastResult(prompt)["slug"]);
        return { command: pushAndCloneMain() };
      }),
      stopDevServer,
      catalogCall("openArtifactPreview", () => ({
        slug: created,
        path: fresh,
      })),
      stopDevServer,
      call("bash", () => ({
        command: `cd ${fresh} && echo '<title>Fresh</title>' > artifacts/${created}/index.html`,
      })),
      catalogCall("publishArtifact", () => ({
        slug: created,
        path: fresh,
        message: "From a fresh clone",
      })),
      call("bash", () => ({
        command: `git -C /vercel/sandbox/origin.git log --first-parent --format='%an|%cn|%s' -3 artifact/${created}`,
      })),
      "Done.",
    );
    await fixture.mention({ text: "Edit the artifact.", ts: THREAD_TS });
    await fixture.drain();

    const results = toolResults(fixture.model.agentPrompts()).map((result) =>
      typeof result === "string" && result.startsWith("{")
        ? JSON.parse(result)
        : result,
    );
    expect(results[4]).toEqual(expect.objectContaining({ slug: created }));
    expect(results[7]).toEqual(
      expect.objectContaining({ commit_sha: expect.any(String) }),
    );
    expect(String(results[8].stdout).trim().split("\n")).toEqual([
      "Hook Bot|Hook Bot|From a fresh clone",
      "Hook Bot|Hook Bot|Merge remote-tracking branch 'origin/main' into artifact/" +
        created,
      "Hook Bot|Hook Bot|page",
    ]);
  });

  it("saves a Turn's unpublished changes as a draft, which another checkout opens until a publish", async () => {
    const fixture = await createFixture();
    let created = "";
    const slug = () => created;
    const origin = "/vercel/sandbox/origin.git";
    const showDraft = () =>
      `git -C ${origin} show refs/drafts/${created}:artifacts/${created}/index.html`;
    const recloneScript = () =>
      [
        `rm -rf ${CHECKOUT}`,
        `bare=${origin}`,
        `git clone -q "$bare" ${CHECKOUT}`,
        `cd ${CHECKOUT} && git remote set-url origin ${ORIGIN}`,
        `git config "url.$bare.insteadOf" ${ORIGIN}`,
        "git config user.email ada@example.com && git config user.name Ada",
      ].join(" && ");
    fixture.model.reply(
      call("bash", () => ({ command: checkoutScript() })),
      createCall,
      call("bash", (prompt) => {
        created = String(lastResult(prompt)["slug"]);
        return { command: "true" };
      }),
      editPage(slug, "Draft one"),
      stopDevServer,
      "Done.",
    );
    await fixture.mention({ text: "Make an artifact.", ts: THREAD_TS });
    await fixture.drain();

    const outputs: Record<string, unknown>[] = [];
    const keep = (prompt: AgentPrompt) => outputs.push(lastResult(prompt));
    fixture.model.reply(
      call("bash", () => ({ command: `${showDraft()} && ${recloneScript()}` })),
      catalogCall("openArtifactPreview", () => ({
        slug: created,
        path: CHECKOUT,
      })),
      call("bash", (prompt) => {
        keep(prompt);
        return {
          command: `cd ${CHECKOUT} && git branch --show-current && cat artifacts/${created}/index.html`,
        };
      }),
      call("bash", (prompt) => {
        keep(prompt);
        return {
          command:
            'read -r pid < /tmp/jr/artifact-preview.pid && kill -- "-$pid"',
        };
      }),
      catalogCall("publishArtifact", () => ({
        slug: created,
        path: CHECKOUT,
        message: "From the draft",
      })),
      call("bash", (prompt) => {
        keep(prompt);
        return { command: `git -C ${origin} for-each-ref refs/drafts` };
      }),
      call("bash", (prompt) => {
        keep(prompt);
        return {
          command: `cd ${CHECKOUT} && echo '<title>Draft two</title>' > artifacts/${created}/index.html`,
        };
      }),
      "Done.",
    );
    await fixture.mention({
      text: "Keep editing it.",
      ts: "1712345.000300",
      threadTs: THREAD_TS,
    });
    await fixture.drain();

    fixture.model.reply(
      call("bash", () => ({ command: showDraft() })),
      call("bash", (prompt) => {
        keep(prompt);
        return {
          command: `cd ${CHECKOUT} && git update-ref -d refs/remotes/origin/drafts/${created} && echo '<title>Draft three</title>' > artifacts/${created}/index.html`,
        };
      }),
      "Done.",
    );
    await fixture.mention({
      text: "Is it saved?",
      ts: "1712345.000400",
      threadTs: THREAD_TS,
    });
    await fixture.drain();

    fixture.model.reply(
      call("bash", () => ({ command: showDraft() })),
      call("bash", (prompt) => {
        keep(prompt);
        return { command: "true" };
      }),
      "Done.",
    );
    await fixture.mention({
      text: "And now?",
      ts: "1712345.000500",
      threadTs: THREAD_TS,
    });
    await fixture.drain();

    const [opened, shown, published, emptied, saved, resaved] = outputs;
    expect(opened).toEqual(expect.objectContaining({ slug: created }));
    expect(String(shown!["stdout"]).trim().split("\n")).toEqual([
      `artifact/${created}`,
      "<title>Draft one</title>",
    ]);
    expect(published).toEqual(
      expect.objectContaining({ commit_sha: expect.any(String) }),
    );
    expect(String(emptied!["stdout"]).trim()).toBe("");
    expect(String(saved!["stdout"]).trim()).toBe("<title>Draft two</title>");
    expect(String(resaved!["stdout"]).trim()).toBe(
      "<title>Draft three</title>",
    );
  });

  it("publishes the draft from the dev preview in a sandbox of its own, as the person who clicks", async () => {
    const hostDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "artifacts-origin-"),
    );
    const bare = path.join(hostDir, "origin.git");
    const gitConfig = path.join(hostDir, "gitconfig");
    await fs.writeFile(
      gitConfig,
      `[url "${bare}"]\n\tinsteadOf = ${REPOSITORY}\n`,
    );
    vi.stubEnv("GIT_CONFIG_GLOBAL", gitConfig);
    try {
      const fixture = await createFixture([identity]);
      let created = "";
      fixture.model.reply(
        call("bash", () => ({ command: checkoutScript(REPOSITORY, bare) })),
        createCall,
        call("bash", (prompt) => {
          created = String(lastResult(prompt)["slug"]);
          return { command: `touch ${CHECKOUT}/FAIL` };
        }),
        editPage(() => created, "Draft one"),
        stopDevServer,
        "Done.",
      );
      await fixture.mention({ text: "Make an artifact.", ts: THREAD_TS });
      await fixture.drain();

      const conversationId = fixture.conversationId(THREAD_TS);
      const base = `/api/artifacts/${created}`;
      const versions = async () =>
        await (
          await fixture.dashboardRequest(VIEWER, `${base}/versions`)
        ).json();
      const publish = async () =>
        await (
          await fixture.dashboardRequest(VIEWER, `${base}/publish`, {
            method: "POST",
          })
        ).json();
      await expect(publish()).rejects.toThrow(/returned 403/);
      await fixture.webJoin(conversationId);
      expect(await versions()).toEqual(
        expect.objectContaining({
          canPublish: true,
          draftSavedAt: expect.any(String),
          publish: null,
          versions: [],
        }),
      );

      expect(await publish()).toEqual(
        expect.objectContaining({ error: null, status: "queued" }),
      );
      await fixture.drain();
      expect(await versions()).toEqual(
        expect.objectContaining({
          draftSavedAt: expect.any(String),
          publish: expect.objectContaining({
            error: expect.stringContaining(
              "The changes didn't pass the checks, so nothing was published.",
            ),
            status: "failed",
          }),
          versions: [],
        }),
      );

      fixture.model.reply(
        call("bash", () => ({ command: `rm ${CHECKOUT}/FAIL` })),
        editPage(() => created, "Draft two"),
        "Done.",
      );
      await fixture.mention({
        text: "Fix it.",
        ts: "1712345.000300",
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      await publish();
      await fixture.drain();

      const listed = await versions();
      expect(listed).toEqual(
        expect.objectContaining({
          draftSavedAt: null,
          publish: expect.objectContaining({
            error: null,
            status: "published",
          }),
          versions: [
            expect.objectContaining({
              message: "Publish changes from the dev preview",
              published: true,
            }),
          ],
        }),
      );
      const git = (...args: string[]) =>
        execFileSync("git", ["-C", bare, ...args], { encoding: "utf8" }).trim();
      expect(git("log", "-1", "--format=%an|%s", `artifact/${created}`)).toBe(
        "Hook Bot|Publish changes from the dev preview",
      );
      expect(
        git("show", `artifact/${created}:artifacts/${created}/index.html`),
      ).toBe("<title>Draft two</title>");
      expect(git("for-each-ref", "refs/drafts")).toBe("");
    } finally {
      await fs.rm(hostDir, { force: true, recursive: true });
    }
  });

  it("shows the dev server's output when it does not start", async () => {
    const fixture = await createFixture();
    let created = "";
    fixture.model.reply(
      call("bash", () => ({ command: checkoutScript() })),
      createCall,
      call("bash", (prompt) => {
        created = String(lastResult(prompt)["slug"]);
        return { command: `rm ${CHECKOUT}/dev-server.cjs` };
      }),
      catalogCall("openArtifactPreview", () => ({
        slug: created,
        path: CHECKOUT,
      })),
      "Done.",
    );
    await fixture.mention({ text: "Preview an artifact.", ts: THREAD_TS });
    await fixture.drain();

    const results = toolResults(fixture.model.agentPrompts());
    expect(String(results[3])).toContain("The dev server did not start.");
    expect(String(results[3])).toContain("dev-server.cjs");
  });

  it("stops a publish whose checks fail, before it pushes", async () => {
    const fixture = await createFixture();
    let created = "";
    fixture.model.reply(
      call("bash", () => ({ command: checkoutScript() })),
      createCall,
      call("bash", (prompt) => {
        created = String(lastResult(prompt)["slug"]);
        return { command: `touch ${CHECKOUT}/FAIL` };
      }),
      catalogCall("publishArtifact", () => ({
        slug: created,
        path: CHECKOUT,
        message: "Broken",
      })),
      stopDevServer,
      call("bash", () => ({
        command: "git -C /vercel/sandbox/origin.git branch --list 'artifact/*'",
      })),
      "Done.",
    );
    await fixture.mention({ text: "Make an artifact.", ts: THREAD_TS });
    await fixture.drain();

    const results = toolResults(fixture.model.agentPrompts());
    expect(String(results[3])).toContain("pnpm check:publish failed.");
    expect(String(results[3])).toContain("checking");
    expect(String(results.at(-1))).not.toContain("artifact/");
    const versions = await testApp()
      .sql.db()
      .select()
      .from(juniorArtifactVersions)
      .where(eq(juniorArtifactVersions.slug, created));
    expect(versions).toEqual([]);
  });

  it("refuses a checkout of another repository", async () => {
    const fixture = await createFixture();
    fixture.model.reply(
      call("bash", () => ({
        command: checkoutScript(
          "https://x-access-token:secret@git.example.com/acme/other.git",
        ),
      })),
      createCall,
      "Done.",
    );
    await fixture.mention({ text: "Make an artifact.", ts: THREAD_TS });
    await fixture.drain();

    const results = toolResults(fixture.model.agentPrompts());
    expect(String(results[1])).toBe(
      `The origin of ${CHECKOUT} is git.example.com/acme/other, not ${REPOSITORY}. Clone ${REPOSITORY}, and call this tool with the path of that clone.`,
    );
    expect(await testApp().sql.db().select().from(juniorArtifacts)).toEqual([]);
  });

  it("refuses a commit older than the published one", async () => {
    const fixture = await createFixture();
    let created = "";
    const rollBack = () =>
      [
        `cd ${CHECKOUT}`,
        "git reset -q --hard HEAD~1",
        `git push -q -f --no-verify origin HEAD:artifact/${created}`,
      ].join(" && ");
    fixture.model.reply(
      call("bash", () => ({ command: checkoutScript() })),
      createCall,
      call("bash", (prompt) => {
        created = String(lastResult(prompt)["slug"]);
        return { command: "true" };
      }),
      editPage(() => created, "one"),
      catalogCall("publishArtifact", () => ({
        slug: created,
        path: CHECKOUT,
        message: "one",
      })),
      editPage(() => created, "two"),
      catalogCall("publishArtifact", () => ({
        slug: created,
        path: CHECKOUT,
        message: "two",
      })),
      call("bash", () => ({ command: rollBack() })),
      catalogCall("publishArtifact", () => ({
        slug: created,
        path: CHECKOUT,
        message: "unused",
      })),
      stopDevServer,
      "Done.",
    );
    await fixture.mention({ text: "Make an artifact.", ts: THREAD_TS });
    await fixture.drain();

    const results = toolResults(fixture.model.agentPrompts());
    expect(String(results.at(-2))).toBe(
      `A newer commit of artifact/${created} was published meanwhile. Publish again to merge it in.`,
    );
    const versions = await testApp()
      .sql.db()
      .select({
        message: juniorArtifactVersions.message,
        published: juniorArtifactVersions.published,
      })
      .from(juniorArtifactVersions)
      .where(eq(juniorArtifactVersions.slug, created));
    expect(versions).toEqual(
      expect.arrayContaining([
        { message: "one", published: false },
        { message: "two", published: true },
      ]),
    );
  });

  it("lets only the owner unpublish", async () => {
    const fixture = await createFixture();
    await testApp()
      .sql.db()
      .insert(juniorArtifacts)
      .values({ createdAt: new Date(), slug: "imported-a1b2" });
    fixture.model.reply(
      catalogCall("unpublishArtifact", () => ({ slug: "imported-a1b2" })),
      "Done.",
    );
    await fixture.mention({ text: "Unpublish it.", ts: THREAD_TS });
    await fixture.drain();

    expect(toolResults(fixture.model.agentPrompts())).toEqual([
      "Only the owner of artifact imported-a1b2 can unpublish it. Ask them to.",
    ]);
  });
});
