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

useDatabase();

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
          // Hosted Linear returns the issue as JSON text, not structuredContent.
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
              conversationId: threadId,
            }),
          onToolSuccess: async (input) => {
            return await pluginHooks.afterMcpTool({
              ...input,
              conversationId: threadId,
            });
          },
        },
      );

      try {
        await builtApp.stores.conversations.recordActivity({
          destination: { platform: "local" as const, conversationId: threadId },
          conversationId: threadId,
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
            // The saved card names the issue by Linear's uuid.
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
          conversationId: threadId,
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
        // A new issue gets the requester footer. An edit keeps the text.
        // This install has no dashboard, so the footer has no session link.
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
              // A plugin bug: it links the object of a read.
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
            conversationId: threadId,
          });
        },
      },
    );

    try {
      await builtApp.stores.conversations.recordActivity({
        destination: { platform: "local" as const, conversationId: threadId },
        conversationId: threadId,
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
      // A read-only tool's hook gets no annotation store.
      expect(readStores).toEqual([undefined]);
      await expect(
        listThreadAnnotations(builtApp.sql.db(), threadId),
      ).resolves.toEqual([]);
    } finally {
      await server.close();
    }
  });
});
