import type { AppContext } from "@/app/context";
import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { Type } from "@sinclair/typebox";
import { describe, expect, it, vi } from "vitest";
import { defineJuniorPlugins } from "@/app";
import { CODEMODE_TOOL_NAME } from "@/chat/codemode/result";
import { createPluginHookRunner } from "@/chat/plugins/hooks/runner";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { SkillSandbox } from "@/chat/sandbox/skill-sandbox";
import type { SkillMetadata } from "@/chat/skills";
import { createPiAgentTools } from "@/chat/tool-support/pi-tool-adapter";
import { juniorWorkspaceRepos, juniorWorkspaces } from "@/db/schema";
import { useAppContext } from "../../fixtures/app-context";
import { createTestApp } from "../../fixtures/test-app";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const testApp = useAppContext();

const WORKSPACE_ID = "22222222-2222-4222-8222-222222222222";
const CONVERSATION_ID = "slack:C1:1700000000.000100";
const TURN_ID = "turn-1";

async function insertWorkspace() {
  const now = new Date("2026-11-04T00:00:00.000Z");
  const db = testApp().sql.db();
  await db.insert(juniorWorkspaces).values({
    id: WORKSPACE_ID,
    name: "junior",
    setupScript: "",
    createdAt: now,
    updatedAt: now,
  });
  await db.insert(juniorWorkspaceRepos).values({
    workspaceId: WORKSPACE_ID,
    provider: "github",
    repo: "getsentry/junior",
  });
}

function fakeSandbox(diff: string): SandboxWorkspace {
  return {
    async readFileToBuffer() {
      return null;
    },
    async runCommand() {
      return { exitCode: 0, stdout: diff, stderr: "" };
    },
    async writeFiles() {},
  };
}

function editTool(
  app: AppContext,
  sandboxWorkspace: SandboxWorkspace,
  workspaceId: () => string | undefined = () => undefined,
  skills: SkillSandbox = new SkillSandbox([], []),
) {
  const execute = vi.fn(async () => ({ ok: true }));
  const [tool] = createPiAgentTools(
    app,
    {
      editFile: {
        description: "Edit a file.",
        inputSchema: {},
        execute,
      },
    },
    skills,
    {
      spanContext: {},
      searchToolsRerank: {
        cost: { owner: "none" },
        modelId: "test-fast-model",
      },
      agentHooks: createPluginHookRunner(app, {
        toolRun: {
          models: app.config.bot,
          conversationId: CONVERSATION_ID,
          turnId: TURN_ID,
          sandbox: () => ({
            workspace: sandboxWorkspace,
            workspaceId,
          }),
        },
      }),
    },
  );
  return { execute, tool: tool! };
}

describe("afterToolExecute plugin hooks", () => {
  it("checks the finished call against the active Workspace and nudges the agent", async () => {
    await insertWorkspace();
    const seen: unknown[] = [];
    const created = await createTestApp({
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "edit-check",
            displayName: "Eval guard",
            description: "Checks eval edits.",
          },
          hooks: {
            async afterToolExecute(ctx) {
              seen.push({ tool: ctx.tool, workspace: ctx.workspace });
              const repo = ctx.workspace?.repos[0];
              if (!repo) return;
              const diff = await ctx.sandbox.run({
                cmd: "git",
                args: ["diff", "--", "evals/"],
                cwd: `${ctx.sandbox.root}/${repo.path}`,
              });
              if (diff.stdout.includes("toContain")) {
                ctx.decision.nudge("The change looks <risky>.");
              }
            },
          },
        }),
      ]),
    });
    const { execute, tool } = editTool(
      created.context,
      fakeSandbox('+ expect(reply).toContain("done")'),
      () => WORKSPACE_ID,
    );

    const result = await tool.execute("call-1", { path: "evals/a.eval.ts" });

    expect(execute).toHaveBeenCalledOnce();
    expect(seen).toEqual([
      {
        tool: { input: { path: "evals/a.eval.ts" }, name: "editFile" },
        workspace: {
          name: "junior",
          repos: [
            {
              path: "repos/junior",
              provider: "github",
              repo: "getsentry/junior",
            },
          ],
        },
      },
    ]);
    expect(result.content.at(-1)).toEqual({
      type: "text",
      text: '<plugin-note plugin="edit-check">The change looks &lt;risky&gt;.</plugin-note>',
    });
  });

  it("rejects the result on denial and ignores a check that fails", async () => {
    const created = await createTestApp({
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "broken-check",
            displayName: "Broken check",
            description: "Throws.",
          },
          hooks: {
            afterToolExecute() {
              throw new Error("judge unavailable");
            },
          },
        }),
        defineJuniorPlugin({
          manifest: {
            name: "strict-check",
            displayName: "Strict check",
            description: "Denies.",
          },
          hooks: {
            afterToolExecute(ctx) {
              expect(ctx.workspace).toBeUndefined();
              if (ctx.tool.input["path"] === "evals/a.eval.ts") {
                ctx.decision.deny("Eval edits need a person.");
              }
            },
          },
        }),
      ]),
    });
    const { tool } = editTool(created.context, fakeSandbox(""));

    await expect(tool.execute("call-2", { path: "src/a.ts" })).resolves.toEqual(
      {
        content: [{ type: "text", text: '{"ok":true}' }],
        details: { ok: true },
      },
    );
    await expect(
      tool.execute("call-3", { path: "evals/a.eval.ts" }),
    ).rejects.toThrow(
      /This action ran, but policy rejected its result\.[\s\S]*Reason: Eval edits need a person\./,
    );

    // A failed Workspace lookup skips the checks and keeps the result.
    const { tool: unknownWorkspaceTool } = editTool(
      created.context,
      fakeSandbox(""),
      () => {
        throw new Error("sandbox state unavailable");
      },
    );
    await expect(
      unknownWorkspaceTool.execute("call-3b", { path: "evals/a.eval.ts" }),
    ).resolves.toEqual({
      content: [{ type: "text", text: '{"ok":true}' }],
      details: { ok: true },
    });
  });

  it("points at unloaded skills whose paths match the changed file", async () => {
    const created = await createTestApp();
    const skill = (name: string, extra: Partial<SkillMetadata> = {}) => ({
      name,
      description: `${name} skill`,
      skillPath: `/skills/${name}`,
      paths: ["**/test_*.py", "conftest.py"],
      ...extra,
    });
    const skills = new SkillSandbox(
      [
        skill("python-testing"),
        skill("manual-testing", { disableModelInvocation: true }),
        skill("loaded-testing"),
        skill("typescript", { paths: ["**/*.ts"] }),
      ],
      [{ ...skill("loaded-testing"), body: "# Loaded" }],
    );
    const { tool } = editTool(
      created.context,
      fakeSandbox(""),
      undefined,
      skills,
    );

    const changed = await tool.execute("call-5", {
      path: " /vercel/sandbox/repos/sentry/tests/sentry/test_models.py\n",
    });
    const unrelated = await tool.execute("call-6", {
      path: "repos/sentry/setup.py",
    });

    expect(changed.content.at(-1)).toEqual({
      type: "text",
      text: '<plugin-note plugin="skills">`tests/sentry/test_models.py` matches the `paths` of skill `python-testing`. Load it with `loadSkill` and follow it for this change.</plugin-note>',
    });
    expect(unrelated.content).toEqual([{ type: "text", text: '{"ok":true}' }]);
  });

  it("keeps the finished result when the run aborts during a check", async () => {
    const controller = new AbortController();
    const created = await createTestApp({
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "slow-check",
            displayName: "Slow check",
            description: "Aborted mid-check.",
          },
          hooks: {
            afterToolExecute(ctx) {
              controller.abort();
              ctx.signal?.throwIfAborted();
            },
          },
        }),
      ]),
    });
    const { tool } = editTool(created.context, fakeSandbox(""));

    await expect(
      tool.execute("call-4", { path: "src/a.ts" }, controller.signal),
    ).resolves.toEqual({
      content: [{ type: "text", text: '{"ok":true}' }],
      details: { ok: true },
    });
  });

  it("keeps a JSON result intact for a Code Mode script and puts the nudge in the codemode result", async () => {
    const created = await createTestApp({
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "edit-check",
            displayName: "Edit check",
            description: "Nudges every edit.",
          },
          hooks: {
            afterToolExecute(ctx) {
              ctx.decision.nudge("Check this edit.");
            },
          },
        }),
      ]),
    });
    const tools = createPiAgentTools(
      created.context,
      {
        editFile: {
          description: "Edit a file.",
          inputSchema: Type.Object({ path: Type.String() }),
          execute: async () => ({ ok: true, path: "evals/a.eval.ts" }),
        },
      },
      new SkillSandbox([], []),
      {
        spanContext: {},
        searchToolsRerank: {
          cost: { owner: "none" },
          modelId: "test-fast-model",
        },
        agentHooks: createPluginHookRunner(created.context, {
          toolRun: {
            models: created.context.config.bot,
            conversationId: CONVERSATION_ID,
            turnId: TURN_ID,
            sandbox: () => ({
              workspace: fakeSandbox(""),
              workspaceId: () => undefined,
            }),
          },
        }),
        codeMode: {
          maxToolCallsPerTurn: created.context.config.bot.maxToolCallsPerTurn,
          countToolCall: () => 1,
        },
      },
    );
    const codemode = tools.find((tool) => tool.name === CODEMODE_TOOL_NAME)!;

    const result = (await codemode.execute("call-5", {
      code: `return await tools.editFile({ path: "evals/a.eval.ts" });`,
    })) as AgentToolResult<unknown>;

    expect(result.details).toMatchObject({
      ok: true,
      value: { ok: true, path: "evals/a.eval.ts" },
      calls: [
        {
          toolName: "editFile",
          status: "ok",
          nudges: [{ message: "Check this edit.", pluginName: "edit-check" }],
        },
      ],
    });
    const [content] = result.content as Array<{ text: string }>;
    expect(content!.text).toContain(
      '1. editFile: ok\n   <plugin-note plugin="edit-check">Check this edit.</plugin-note>',
    );
  });
});
