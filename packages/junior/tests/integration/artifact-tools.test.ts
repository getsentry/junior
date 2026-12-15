import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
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
import type { AgentPrompt } from "../fixtures/ai-gateway";
import { useAppContext } from "../fixtures/app-context";
import {
  THREAD_TS,
  CHECKOUT,
  REPOSITORY,
  ORIGIN,
  VIEWER,
  call,
  catalogCall,
  lastResult,
  toolResults,
  checkoutScript,
  editPage,
  stopDevServer,
  identity,
  createCall,
  createArtifactFixture,
} from "../fixtures/artifact-tools";
import { testViewer } from "../fixtures/user";

const testApp = useAppContext();

describe("artifact tools", { timeout: 60_000 }, () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("creates, publishes, and unpublishes an artifact", async () => {
    const fixture = await createArtifactFixture();
    let created = "";
    const slug = () => created;
    // Another person changes the framework on main between the publishes.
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
      // The dashboard opens the dev preview's card beside the Thread.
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
    // The tool made the branch, and named the person who asked as owner.
    const [shownBranch, owner] = String(branch.stdout).trim().split("\n");
    expect(shownBranch).toBe(`artifact/${created}`);
    expect(owner).toBe("Test User");
    expect(published).toEqual({
      commit_sha: expect.stringMatching(/^[0-9a-f]{40}$/),
      files: 2,
      // The card takes its title from the page.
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
    // The second publish merged main into the pushed branch.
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
    // The newest change names a version, not the merge of main.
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
    const fixture = await createArtifactFixture();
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
    const threadId = fixture.conversationId(THREAD_TS);
    await fixture.webJoin(threadId);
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
      // The newest build of the checkout's files, at a host of its own.
      draftBuildUrl: expect.stringMatching(
        new RegExp(`^https://[0-9a-f]{7}--${created}\\.artifacts\\.test/$`),
      ),
      draftSavedAt: null,
      publish: null,
      versions: [
        {
          commitSha: expect.stringMatching(/^[0-9a-f]{40}$/),
          createdAt: expect.any(String),
          message: "Add the chart",
          published: true,
          // The live version serves from the published host, which the CDN
          // caches.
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
    // A commit that was never published has no saved version.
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
    const fixture = await createArtifactFixture();
    let created = "";
    fixture.model.reply(
      call("bash", () => ({ command: checkoutScript() })),
      createCall,
      // Not committed: the preview shows the checkout as it is.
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
      // The card takes its title from the checkout's page.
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
    // The server answered only because it got the secret and the origin.
    expect(preview?.upstreamUrl).toMatch(/-5173\.preview\.localhost$/);
    expect(preview?.checkoutPath).toBe(CHECKOUT);
    // The Turn stopped the server. A viewer starts it again with no Turn.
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
    // A start while it runs leaves it running.
    const again = await fixture.dashboardRequest(VIEWER, `${path}/start`, {
      method: "POST",
    });
    expect(await again.json()).toEqual({ status: "running" });

    // Stop it, so the next test can start its own on the same port.
    fixture.model.reply(stopDevServer, "Done.");
    await fixture.mention({
      text: "Stop the preview.",
      ts: "1712345.000300",
      threadTs: THREAD_TS,
    });
    await fixture.drain();
  });

  it("works in a shallow clone of main, and commits as the plugin's git identity", async () => {
    const fixture = await createArtifactFixture([identity]);
    const fresh = "/vercel/sandbox/fresh";
    let created = "";
    // Push the page, then change main, so the preview must merge main.
    const pushAndCloneMain = () =>
      [
        `cd ${CHECKOUT}`,
        "git add -A && git commit -qm page",
        `git push -q origin HEAD:refs/heads/artifact/${created}`,
        "git switch -q main && echo v2 > framework.txt",
        "git add -A && git commit -qm 'Framework v2' && git push -q origin main",
        // What github_cloneRepository makes: one branch, one commit deep.
        // file:// so that --depth applies to a local origin.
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
    // The tools' commit and merge carry the plugin's identity, as the
    // commit that bash made does.
    expect(String(results[8].stdout).trim().split("\n")).toEqual([
      "Hook Bot|Hook Bot|From a fresh clone",
      "Hook Bot|Hook Bot|Merge remote-tracking branch 'origin/main' into artifact/" +
        created,
      "Hook Bot|Hook Bot|page",
    ]);
  });

  it("saves a Turn's unpublished changes as a draft, which another checkout opens until a publish", async () => {
    const fixture = await createArtifactFixture();
    let created = "";
    const slug = () => created;
    const origin = "/vercel/sandbox/origin.git";
    const showDraft = () =>
      `git -C ${origin} show refs/drafts/${created}:artifacts/${created}/index.html`;
    // A new sandbox: a fresh clone at the same path, which never pushed the
    // artifact's branch.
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

    // A save whose Turn stopped after its push, before it recorded the
    // draft, left the checkout's copy of the draft behind.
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
    // The fresh clone got the branch and the draft's change from origin.
    expect(String(shown!["stdout"]).trim().split("\n")).toEqual([
      `artifact/${created}`,
      "<title>Draft one</title>",
    ]);
    expect(published).toEqual(
      expect.objectContaining({ commit_sha: expect.any(String) }),
    );
    // The publish deleted the draft that it included.
    expect(String(emptied!["stdout"]).trim()).toBe("");
    // The next Turn's change saved a new draft.
    expect(String(saved!["stdout"]).trim()).toBe("<title>Draft two</title>");
    // The next save still replaced the draft that the checkout had made.
    expect(String(resaved!["stdout"]).trim()).toBe(
      "<title>Draft three</title>",
    );
  });

  it("builds the dev preview's files after each edit, for the people in the Thread", async () => {
    const fixture = await createArtifactFixture();
    let created = "";
    const slug = () => created;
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

    const db = testApp().sql.db();
    const readBuild = async () => {
      const [row] = await db
        .select({
          manifest: juniorArtifactPreviews.draftBuildManifest,
          startedAt: juniorArtifactPreviews.draftBuildStartedAt,
          tree: juniorArtifactPreviews.draftBuildTree,
        })
        .from(juniorArtifactPreviews)
        .where(eq(juniorArtifactPreviews.slug, created));
      const index = row?.manifest?.["index.html"];
      const page = index
        ? await new Response(
            await fixture.attachmentStorage.get(
              artifactFileKey(created, index.sha256),
            ),
          ).text()
        : undefined;
      return { ...row, page };
    };
    const built = await readBuild();
    // The build has the edit, not yet committed, and talks to the dashboard.
    expect(built.page).toBe(
      '<title>Draft one</title>\n<script data-dashboard="https://junior.example.com"></script>',
    );
    expect(new Set(Object.keys(built.manifest ?? {}))).toEqual(
      new Set(["assets/vendor-1a2b.js", "index.html"]),
    );
    await fixture.webJoin(fixture.conversationId(THREAD_TS));
    const versions = await (
      await fixture.dashboardRequest(
        VIEWER,
        `/api/artifacts/${created}/versions`,
      )
    ).json();
    expect(versions.draftBuildUrl).toBe(
      `https://${built.tree!.slice(0, 7)}--${created}.artifacts.test/`,
    );

    // A Turn that changes no file builds nothing; the next edit builds again.
    fixture.model.reply(
      call("bash", () => ({ command: `cd ${CHECKOUT} && git status --short` })),
      "Done.",
    );
    await fixture.mention({
      text: "Anything to change?",
      ts: "1712345.000300",
      threadTs: THREAD_TS,
    });
    await fixture.drain();
    expect(await readBuild()).toEqual(built);
    fixture.model.reply(editPage(slug, "Draft two"), "Done.");
    await fixture.mention({
      text: "Rename it.",
      ts: "1712345.000400",
      threadTs: THREAD_TS,
    });
    await fixture.drain();
    const rebuilt = await readBuild();
    expect(rebuilt.tree).not.toBe(built.tree);
    expect(rebuilt.page).toContain("<title>Draft two</title>");
  });

  it("publishes the draft from the dev preview in a sandbox of its own, as the person who clicks", async () => {
    // Each sandbox is its own directory, so origin is on the host, where
    // the publish's fresh clone finds it through the global git config.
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
      const fixture = await createArtifactFixture([identity]);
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

      const threadId = fixture.conversationId(THREAD_TS);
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
      // Publishing acts in the Thread, so a reader who has not joined it
      // cannot.
      await expect(publish()).rejects.toThrow(/returned 403/);
      await fixture.webJoin(threadId);
      expect(await versions()).toEqual(
        expect.objectContaining({
          canPublish: true,
          draftSavedAt: expect.any(String),
          publish: null,
          versions: [],
        }),
      );

      // The draft has the FAIL file, so its checks fail. The job runs when
      // the queue delivers it.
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
      // The publish committed the draft as the person, with the plugins'
      // env, pushed the branch, and deleted the draft it took in.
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
    const fixture = await createArtifactFixture();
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
    const fixture = await createArtifactFixture();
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
    const fixture = await createArtifactFixture();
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
    // Nothing was reserved.
    expect(await testApp().sql.db().select().from(juniorArtifacts)).toEqual([]);
  });

  it("refuses a commit older than the published one", async () => {
    const fixture = await createArtifactFixture();
    let created = "";
    // Publish a second commit, then move the branch back to the first.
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
    const fixture = await createArtifactFixture();
    // An imported artifact, whose owner nobody verified.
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
