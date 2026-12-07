import { describe, expect, it } from "vitest";
import { createSlackListCreateTool } from "@/chat/slack/tools/list/create";
import { createSlackListUpdateItemTool } from "@/chat/slack/tools/list/update-item";
import type { ToolState } from "@/chat/tool-support/types";
import { slackListsCreateOk } from "../fixtures/slack/factories/api";
import {
  getCapturedSlackApiCalls,
  queueSlackApiResponse,
} from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

function createToolState(): ToolState {
  const operationResultCache = new Map<string, unknown>();

  return {
    getOperationResult: <T>(operationKey: string): T | undefined =>
      operationResultCache.get(operationKey) as T | undefined,
    setOperationResult: async (operationKey, result) => {
      operationResultCache.set(operationKey, result);
    },
  };
}

async function executeTool<TInput>(tool: any, input: TInput) {
  if (typeof tool?.execute !== "function") {
    throw new Error("tool execute function missing");
  }
  return await tool.execute(input, {} as any);
}

describe("slack list create/update tools", () => {
  it("creates a list, persists thread artifact state, and deduplicates repeated create calls", async () => {
    queueSlackApiResponse("slackLists.create", {
      body: slackListsCreateOk({ listId: "LIST_ABC" }),
    });
    queueSlackApiResponse("files.info", {
      body: {
        ok: true,
        file: {
          id: "LIST_ABC",
          permalink: "https://example.invalid/files/LIST_ABC",
        },
      },
    });

    const state = createToolState();
    const tool = createSlackListCreateTool(testApp(), state);

    const first = await executeTool(tool, { name: "Incident checklist" });
    const second = await executeTool(tool, { name: "Incident checklist" });

    expect(first).toMatchObject({
      list_id: "LIST_ABC",
      url: "https://example.invalid/files/LIST_ABC",
    });
    expect(second).toMatchObject({
      list_id: "LIST_ABC",
      deduplicated: true,
    });

    const createCalls = getCapturedSlackApiCalls("slackLists.create");
    expect(createCalls).toHaveLength(1);
    // Slack rejects a schema without exactly one `text` primary column.
    const schema = createCalls[0]?.params["schema"] as Array<{
      type: string;
      is_primary_column?: boolean;
    }>;
    expect(schema.filter((column) => column.is_primary_column)).toEqual([
      expect.objectContaining({ type: "text" }),
    ]);
    expect(getCapturedSlackApiCalls("files.info")).toHaveLength(1);
  });

  it("updates list items using inferred title/completed columns", async () => {
    queueSlackApiResponse("files.info", {
      body: {
        ok: true,
        file: {
          id: "LIST_ABC",
          list_metadata: slackListsCreateOk({ listId: "LIST_ABC" })
            .list_metadata,
        },
      },
    });
    queueSlackApiResponse("slackLists.items.update", {
      body: { ok: true },
    });

    const state = createToolState();
    const tool = createSlackListUpdateItemTool(testApp(), state);

    const result = await executeTool(tool, {
      list_id: "LIST_ABC",
      item_id: "ROW_77",
      completed: true,
      title: "Ship durable workflow rollout",
    });

    expect(result).toEqual({
      list_id: "LIST_ABC",
      item_id: "ROW_77",
      completed: true,
      title: "Ship durable workflow rollout",
    });

    const updateCalls = getCapturedSlackApiCalls("slackLists.items.update");
    expect(updateCalls).toHaveLength(1);
    expect(updateCalls[0]?.params).toMatchObject({
      list_id: "LIST_ABC",
    });
    expect(updateCalls[0]?.params["cells"]).toEqual([
      {
        row_id: "ROW_77",
        column_id: "COL_DONE",
        checkbox: true,
      },
      {
        row_id: "ROW_77",
        column_id: "COL_TITLE",
        rich_text: [
          {
            type: "rich_text",
            elements: [
              {
                type: "rich_text_section",
                elements: [
                  { type: "text", text: "Ship durable workflow rollout" },
                ],
              },
            ],
          },
        ],
      },
    ]);
  });

  it("fails fast when update fields cannot be mapped to list columns", async () => {
    const state = createToolState();
    const tool = createSlackListUpdateItemTool(testApp(), state);

    await expect(
      executeTool(tool, {
        list_id: "LIST_ABC",
        item_id: "ROW_77",
        completed: true,
      }),
    ).rejects.toMatchObject({
      name: "ToolInputError",
      message: expect.stringContaining(
        "No updatable fields were provided or inferred for this list item",
      ),
    });
    expect(getCapturedSlackApiCalls("slackLists.items.update")).toHaveLength(0);
  });
});
