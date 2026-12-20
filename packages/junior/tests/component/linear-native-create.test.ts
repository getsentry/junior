import { sendSlackReply } from "@/chat/slack/reply";
import { createCallMcpToolTool } from "@/chat/tools/skill/call-mcp-tool";
import { getCapturedSlackApiCalls } from "../msw/handlers/slack-api";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { http } from "msw";
import { afterEach, describe, expect, it } from "vitest";
import { linearPlugin } from "../../../junior-linear/src/index.js";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import { createPluginHookRunner } from "@/chat/plugins/hooks/runner";
import { listThreadAnnotations } from "@/chat/plugins/annotations";
import { parseInlinePluginManifest } from "@/chat/plugins/manifest";
import { mswServer } from "../msw/server";
import * as z from "zod";
import { createTestAppContext } from "../fixtures/app-context";
import { useDatabase } from "../fixtures/sql";
import { createToolState } from "@/chat/tool-support/create-tools";
import { toolActionNeedsReview, undescribedAction } from "@/chat/guardian/gate";

useDatabase();

const ENG_TEAM = {
  id: "5c3af793-df71-4fe2-991c-443f77718f45",
  name: "Engineering",
  key: "ENG",
};
const PY_TEAM_ID = "75de8c9d-0eb9-49ce-89fb-50d6acd5794d";
const ENG_7 = "a2814273-31ba-4dba-848d-742943992f2f";
const ENG_124 = "bb211828-f9b9-40ed-800a-94349f505f08";
const UNREAD = "97b33c12-5b32-4811-bbad-c9e326e889b9";

function newLinearServer(calls: Array<[string, Record<string, unknown>]>) {
  const server = new McpServer({ name: "linear-test", version: "1.0.0" });
  const json = (value: unknown) => ({
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  });
  const read = { annotations: { readOnlyHint: true } };
  const ref = z.object({ id: z.string() });
  const team = z.union([z.object({ key: z.string() }), ref]).optional();
  server.registerTool(
    "RetrieveEntities",
    {
      ...read,
      description: "Retrieve entities",
      inputSchema: {
        entities: z.array(z.object({ type: z.string(), id: z.string() })),
      },
    },
    () =>
      json({
        entities: [
          {
            id: ENG_7,
            type: "Issue",
            title: "Fix login redirect",
            identifier: "ENG-7",
            status: "Backlog",
            team: ENG_TEAM,
            entityName: "Issue",
          },
        ],
      }),
  );
  server.registerTool(
    "ListTeams",
    { ...read, description: "List teams", inputSchema: {} },
    () =>
      json({
        totalCount: 1,
        page: { offset: 0, count: 1, hasMore: false },
        teams: [{ id: PY_TEAM_ID, name: "Python", key: "PY", private: false }],
      }),
  );
  server.registerTool(
    "ListUsers",
    { ...read, description: "List users", inputSchema: {} },
    () => json({ users: [] }),
  );
  server.registerTool(
    "CreateIssue",
    {
      description: "Create an issue",
      inputSchema: {
        team,
        title: z.string(),
        description: z.string().nullable().optional(),
        template: ref.optional(),
      },
    },
    (input) => {
      calls.push(["CreateIssue", input]);
      const issue: Record<string, unknown> = {
        id: ENG_124,
        identifier: "ENG-124",
        title: input.title,
        team: ENG_TEAM,
      };
      if (!input.template) {
        issue["url"] = "https://linear.app/acme/issue/ENG-124/consumer-lag";
      }
      return json(issue);
    },
  );
  server.registerTool(
    "UpdateIssue",
    {
      description: "Update an issue",
      inputSchema: {
        issue: ref,
        team,
        description: z
          .union([
            z.string(),
            z.array(z.object({ type: z.string(), value: z.string() })),
          ])
          .optional(),
      },
    },
    (input) => {
      calls.push(["UpdateIssue", input]);
      return json({
        id: ENG_124,
        identifier: "ENG-124",
        title: "Consumer lag after deploy",
        status: "In Progress",
        url: "https://linear.app/acme/issue/ENG-124/consumer-lag",
      });
    },
  );
  server.registerTool(
    "PostComment",
    {
      description: "Post a comment",
      inputSchema: {
        body: z.string(),
        target: z.object({ type: z.string(), id: z.string() }),
      },
    },
    (input) => {
      calls.push(["PostComment", input]);
      return json({ id: "3cd65f94-293e-463e-9722-85ee3f37dda6" });
    },
  );
  return server;
}

describe("Linear MCP create annotations", () => {
  let manager: McpToolManager | undefined;
  let transport: WebStandardStreamableHTTPServerTransport | undefined;

  afterEach(async () => {
    await manager?.close();
    await transport?.close();
    manager = undefined;
    transport = undefined;
  });

  it.each(["text", "structured"] as const)(
    "annotates created issues from %s save_issue results and updates them",
    async (format) => {
      const saveCalls: Array<Record<string, unknown>> = [];
      const server = new McpServer({ name: "linear-test", version: "1.0.0" });
      server.registerTool(
        "save_issue",
        {
          description: "Create or update a Linear issue",
          inputSchema: {
            id: z.string().optional(),
            team: z.string().optional(),
            title: z.string().optional(),
            description: z.string().optional(),
            priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
            project: z.string().optional(),
            state: z.string().optional(),
          },
        },
        (input) => {
          saveCalls.push(input);
          const issueUrl =
            "https://linear.app/acme/issue/ENG-123/native-linear-issue";
          const issue = {
            id: "ENG-123",
            uuid: "8a87ba83-4e33-4c81-8751-a885a554e2fd",
            title: input.title ?? "Linear MCP create issue",
            description: input.id ? null : input.description,
            status: input.state ?? "Todo",
            assignee: "Sam",
            priority: { value: 2, name: "High" },
            project: "Quality",
            labels: input.id ? ["Bug", { name: "Backend" }] : null,
            updatedAt: input.id ? "2026-09-25T14:00:00Z" : null,
            url: issueUrl,
          };
          return {
            content: [{ type: "text", text: JSON.stringify(issue) }],
            structuredContent:
              format === "structured"
                ? { issue: { ...issue, identifier: issue.id } }
                : undefined,
          };
        },
      );
      server.registerTool(
        "get_issue",
        {
          description: "Get a Linear issue",
          inputSchema: { identifier: z.string() },
        },
        ({ identifier }) => ({
          content: [{ type: "text", text: identifier }],
        }),
      );
      transport = new WebStandardStreamableHTTPServerTransport({
        enableJsonResponse: true,
        sessionIdGenerator: () => "linear-test-session",
      });
      await server.connect(transport);
      mswServer.use(
        http.all("https://mcp.linear.app/mcp", async ({ request }) =>
          transport!.handleRequest(request),
        ),
      );

      const registration = linearPlugin();
      const builtApp = createTestAppContext({ plugins: [registration] });
      const threadId = "local:test:linear-mcp-create-annotations";
      const pluginHooks = createPluginHookRunner(builtApp, {
        actor: { platform: "local", userId: "sam", fullName: "Sam Rivera" },
      });
      const manifest = parseInlinePluginManifest(
        {
          ...registration.manifest,
          configKeys: registration.manifest.configKeys ?? [],
        },
        "/plugins/linear",
      );
      manager = new McpToolManager(
        builtApp,
        [
          {
            dir: "/plugins/linear",
            skillsDir: "/plugins/linear/skills",
            manifest,
          },
        ],
        {
          beforeToolCall: async (input) =>
            await pluginHooks.beforeMcpTool({
              ...input,
              threadId,
            }),
          onToolSuccess: async (input) => {
            return await pluginHooks.afterMcpTool({
              ...input,
              threadId,
            });
          },
        },
      );

      try {
        await builtApp.stores.threads.recordActivity({
          destination: { platform: "local" as const, threadId },
          threadId,
          nowMs: Date.now(),
          source: "local",
          title: "Linear MCP create annotations",
        });

        expect(await manager.activateProvider("linear")).toBe(true);
        const catalog = manager.getActiveToolCatalog();
        expect(catalog.map((tool) => tool.rawName).sort()).toEqual([
          "get_issue",
          "save_issue",
        ]);

        const saveIssue = manager
          .getResolvedActiveTools({ provider: "linear" })
          .find((tool) => tool.rawName === "save_issue");
        if (!saveIssue) {
          throw new Error("save_issue is unavailable after activation");
        }

        const createInput = {
          team: "Engineering",
          title: "Linear MCP create issue",
          description: "Create through the hosted MCP provider.",
          priority: "high",
          project: "Junior",
        } as const;
        const createResult = await saveIssue.execute(createInput);
        expect(createResult.content).toEqual([
          { type: "text", text: expect.stringContaining('"ENG-123"') },
        ]);
        await expect(
          listThreadAnnotations(builtApp.sql.db(), threadId),
        ).resolves.toMatchObject([
          {
            kind: "object",
            objectType: "task",
            key: "ENG-123",
            plugin: "linear",
            subject: {
              id: "8a87ba83-4e33-4c81-8751-a885a554e2fd",
              kind: "issue",
            },
            title: "Linear MCP create issue",
            url: "https://linear.app/acme/issue/ENG-123/native-linear-issue",
          },
        ]);

        expect(createResult.cards).toMatchObject([
          {
            plugin: "linear",
            objectType: "task",
            title: "Linear MCP create issue",
          },
        ]);
        await sendSlackReply(builtApp, {
          channelId: "C123",
          threadId,
          text: "Created the issue.",
          cards: createResult.cards,
        });
        expect(
          getCapturedSlackApiCalls("chat.postMessage").at(-1)?.params[
            "metadata"
          ],
        ).toMatchObject({
          entities: [
            {
              entity_type: "slack#/entities/task",
              url: "https://linear.app/acme/issue/ENG-123/native-linear-issue",
              entity_payload: {
                attributes: { title: { text: "Linear MCP create issue" } },
              },
            },
          ],
        });
        const updateResult = await createCallMcpToolTool(
          manager,
          createToolState(),
        ).execute!(
          {
            tool_name: saveIssue.name,
            arguments: { id: "ENG-123", state: "In Progress" },
          },
          {},
        );
        await expect(
          listThreadAnnotations(builtApp.sql.db(), threadId),
        ).resolves.toHaveLength(1);

        expect(updateResult.details.objectCards).toMatchObject([
          {
            plugin: "linear",
            key: "ENG-123",
          },
        ]);
        expect(saveCalls).toEqual([
          {
            ...createInput,
            description: `${createInput.description}\n\n---\n\nAction taken by ${builtApp.config.bot.name} via **Sam Rivera**`,
          },
          { id: "ENG-123", state: "In Progress" },
        ]);
      } finally {
        await server.close();
      }
    },
  );

  it("reviews, signs and annotates writes from the new Linear tool set", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const server = newLinearServer(calls);
    transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
      sessionIdGenerator: () => "linear-test-session-new-tools",
    });
    await server.connect(transport);
    mswServer.use(
      http.all("https://mcp.linear.app/mcp", async ({ request }) =>
        transport!.handleRequest(request),
      ),
    );

    const registration = linearPlugin({ publicTeams: ["PY"] });
    const builtApp = createTestAppContext({ plugins: [registration] });
    const threadId = "local:test:linear-mcp-new-tools";
    const pluginHooks = createPluginHookRunner(builtApp, {
      actor: { platform: "local", userId: "sam", fullName: "Sam Rivera" },
    });
    const manifest = parseInlinePluginManifest(
      {
        ...registration.manifest,
        configKeys: registration.manifest.configKeys ?? [],
      },
      "/plugins/linear",
    );
    manager = new McpToolManager(
      builtApp,
      [
        {
          dir: "/plugins/linear",
          skillsDir: "/plugins/linear/skills",
          manifest,
        },
      ],
      {
        beforeToolCall: async (input) =>
          await pluginHooks.beforeMcpTool({ ...input, threadId }),
        onToolSuccess: async (input) =>
          await pluginHooks.afterMcpTool({ ...input, threadId }),
      },
    );
    const call = createCallMcpToolTool(manager, createToolState());
    const review = async (tool: string, args: Record<string, unknown>) => {
      const input = { tool_name: `mcp__linear__${tool}`, arguments: args };
      const resolved = await call.resolveApprovalMetadata!(input);
      const action = await undescribedAction("callMcpTool", resolved, input, {
        app: builtApp,
        threadIds: async () => [],
        plugins: { registrations: builtApp.plugins, catalog: builtApp.catalog },
      });
      return { reviewed: toolActionNeedsReview(call, resolved), ...action };
    };
    const run = async (tool: string, args: Record<string, unknown>) =>
      await manager!
        .getResolvedActiveTools({ provider: "linear" })
        .find((candidate) => candidate.rawName === tool)!
        .execute(args);
    const world = (ref: string) => ({ ref, audience: "world" });
    const team = (key: string, audience: "internal" | "world") => ({
      ref: `Linear team ${key}`,
      audience,
    });

    try {
      await builtApp.stores.threads.recordActivity({
        destination: { platform: "local" as const, threadId },
        threadId,
        nowMs: Date.now(),
        source: "local",
        title: "Linear MCP new tools",
      });
      expect(await manager.activateProvider("linear")).toBe(true);

      for (const tool of ["ListUsers", "RetrieveEntities", "ListTeams"]) {
        await expect(review(tool, {})).resolves.toEqual({ reviewed: false });
      }
      const comment = {
        body: "Triaged.",
        target: { type: "Issue", id: ENG_7 },
      };
      await expect(review("PostComment", comment)).resolves.toEqual({
        reviewed: true,
        target: world(`Linear ${ENG_7}`),
      });
      await expect(
        review("CreateIssue", { team: { id: PY_TEAM_ID }, title: "x" }),
      ).resolves.toMatchObject({ target: world(`Linear ${PY_TEAM_ID}`) });

      await run("RetrieveEntities", {
        entities: [{ type: "Issue", id: "ENG-7" }],
      });
      await run("ListTeams", {});

      await expect(review("PostComment", comment)).resolves.toEqual({
        reviewed: true,
        target: team("ENG", "internal"),
      });
      for (const [tool, args, target] of [
        ["UpdateIssue", { issue: { id: ENG_7 } }, team("ENG", "internal")],
        ["UpdateIssue", { issue: { id: UNREAD } }, world(`Linear ${UNREAD}`)],
        [
          "UpdateIssue",
          { issue: { id: ENG_7 }, team: { key: "PY" } },
          team("PY", "world"),
        ],
        ["CreateIssue", { team: { key: "ENG" } }, team("ENG", "internal")],
        ["CreateIssue", { team: { key: "py" } }, world("Linear py")],
        ["CreateIssue", { team: { id: ENG_TEAM.id } }, team("ENG", "internal")],
        ["CreateIssue", { team: { id: PY_TEAM_ID } }, team("PY", "world")],
        ["CreateIssue", { title: "x" }, world("Linear")],
        [
          "PostComment",
          { body: "x", target: { type: "Project", id: ENG_7 } },
          world(`Linear Project ${ENG_7}`),
        ],
      ] as const) {
        await expect(review(tool, args)).resolves.toMatchObject({
          reviewed: true,
          target,
        });
      }

      const created = await run("CreateIssue", {
        team: { key: "ENG" },
        title: "Consumer lag after deploy",
        description: "Lag spikes after each deploy.",
      });
      expect(created.cards).toMatchObject([
        {
          plugin: "linear",
          key: "ENG-124",
          title: "Consumer lag after deploy",
        },
      ]);
      const patch = [{ type: "patch", value: "*** Begin Patch" }];
      const updated = await run("UpdateIssue", {
        issue: { id: ENG_124 },
        description: patch,
      });
      expect(updated.cards).toMatchObject([
        { plugin: "linear", key: "ENG-124" },
      ]);
      await run("PostComment", { body: "Triaged.", target: comment.target });
      await expect(
        listThreadAnnotations(builtApp.sql.db(), threadId),
      ).resolves.toMatchObject([
        {
          key: "ENG-124",
          subject: { id: ENG_124, kind: "issue" },
          url: "https://linear.app/acme/issue/ENG-124/consumer-lag",
        },
      ]);

      const footer = `Action taken by ${builtApp.config.bot.name} via **Sam Rivera**`;
      expect(calls).toEqual([
        [
          "CreateIssue",
          {
            team: { key: "ENG" },
            title: "Consumer lag after deploy",
            description: `Lag spikes after each deploy.\n\n---\n\n${footer}`,
          },
        ],
        ["UpdateIssue", { issue: { id: ENG_124 }, description: patch }],
        [
          "PostComment",
          { body: `Triaged.\n\n---\n\n${footer}`, target: comment.target },
        ],
      ]);

      const urlless = await run("CreateIssue", {
        team: { key: "ENG" },
        title: "From a template",
        template: { id: ENG_7 },
      });
      expect(urlless.cards).toBeUndefined();
      expect(calls.at(-1)).toEqual([
        "CreateIssue",
        {
          team: { key: "ENG" },
          title: "From a template",
          template: { id: ENG_7 },
        },
      ]);
    } finally {
      await server.close();
    }
  });

  it("keeps the tool result and saves nothing when the hook fails or annotates a read", async () => {
    const server = new McpServer({ name: "linear-test", version: "1.0.0" });
    server.registerTool(
      "get_issue",
      {
        annotations: { readOnlyHint: true },
        description: "Get a Linear issue",
        inputSchema: { id: z.string() },
      },
      ({ id }) => ({ content: [{ type: "text", text: id }] }),
    );
    server.registerTool(
      "save_issue",
      {
        description: "Create or update a Linear issue",
        inputSchema: {
          team: z.string().optional(),
          title: z.string().optional(),
        },
      },
      () => ({
        content: [
          {
            type: "text",
            text: "Created [ENG-999](https://linear.app/acme/issue/ENG-999/hook-failure)",
          },
        ],
      }),
    );
    transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
      sessionIdGenerator: () => "linear-test-session-hook-failure",
    });
    await server.connect(transport);
    mswServer.use(
      http.all("https://mcp.linear.app/mcp", async ({ request }) =>
        transport!.handleRequest(request),
      ),
    );

    const registration = linearPlugin();
    const readStores: unknown[] = [];
    const builtApp = createTestAppContext({
      plugins: [
        {
          ...registration,
          hooks: {
            ...registration.hooks,
            afterMcpTool: async (ctx) => {
              if (ctx.tool.name !== "get_issue") {
                throw new Error("annotation failed");
              }
              readStores.push(ctx.annotations);
              return {
                objectAnnotations: [
                  {
                    action: "changed",
                    kind: "object",
                    objectType: "task",
                    key: "ENG-7",
                    title: "Read me",
                    url: "https://linear.app/acme/issue/ENG-7/read-me",
                  },
                ],
              };
            },
          },
        },
      ],
    });
    const threadId = "local:test:linear-mcp-create-hook-failure";
    const pluginHooks = createPluginHookRunner(builtApp);
    const manifest = parseInlinePluginManifest(
      {
        ...registration.manifest,
        configKeys: registration.manifest.configKeys ?? [],
      },
      "/plugins/linear",
    );
    manager = new McpToolManager(
      builtApp,
      [
        {
          dir: "/plugins/linear",
          skillsDir: "/plugins/linear/skills",
          manifest,
        },
      ],
      {
        onToolSuccess: async (input) => {
          return await pluginHooks.afterMcpTool({
            ...input,
            threadId,
          });
        },
      },
    );

    try {
      await builtApp.stores.threads.recordActivity({
        destination: { platform: "local" as const, threadId },
        threadId,
        nowMs: Date.now(),
        source: "local",
        title: "Linear MCP create hook failure",
      });
      expect(await manager.activateProvider("linear")).toBe(true);
      const saveIssue = manager
        .getResolvedActiveTools({ provider: "linear" })
        .find((tool) => tool.rawName === "save_issue");
      if (!saveIssue) {
        throw new Error("save_issue is unavailable after activation");
      }

      await expect(
        saveIssue.execute({
          team: "Engineering",
          title: "Hook failure should not break create",
        }),
      ).resolves.toMatchObject({
        content: [
          {
            type: "text",
            text: "Created [ENG-999](https://linear.app/acme/issue/ENG-999/hook-failure)",
          },
        ],
      });
      const getIssue = manager
        .getResolvedActiveTools({ provider: "linear" })
        .find((tool) => tool.rawName === "get_issue");
      const read = await getIssue!.execute({ id: "ENG-7" });
      expect(read.cards).toBeUndefined();
      expect(readStores).toEqual([undefined]);
      await expect(
        listThreadAnnotations(builtApp.sql.db(), threadId),
      ).resolves.toEqual([]);
    } finally {
      await server.close();
    }
  });
});
