import { describe, expect, it } from "vitest";
import { createSlackCanvasEditTool } from "@/chat/slack/tools/canvas/edit";
import { createSlackCanvasWriteTool } from "@/chat/slack/tools/canvas/write";
import type { ToolState } from "@/chat/tool-support/types";
import { canvasesEditOk, filesInfoOk } from "../fixtures/slack/factories/api";
import {
  getCapturedSlackApiCalls,
  queueSlackApiResponse,
  queueSlackPrivateFileDownload,
} from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

function createState(): ToolState {
  const operationResultCache = new Map<string, unknown>();

  return {
    getOperationResult: <T>(operationKey: string) =>
      operationResultCache.get(operationKey) as T | undefined,
    setOperationResult: async (operationKey: string, result: unknown) => {
      operationResultCache.set(operationKey, result);
    },
  };
}

function queueCanvasRead(
  canvasId: string,
  body: string,
  title = "Reference Canvas",
): void {
  queueSlackApiResponse("files.info", {
    body: filesInfoOk({
      fileId: canvasId,
      title,
      permalink: `https://sentry.slack.com/docs/T000/${canvasId}`,
      urlPrivate: `https://files.slack.com/files-pri/T000-${canvasId}/canvas.md`,
    }),
  });
  queueSlackPrivateFileDownload({ status: 200, body });
}

describe("Slack canvas file-like tools", () => {
  it("edits a canvas with exact replacements and writes the full next markdown body", async () => {
    queueCanvasRead(
      "F0PREVIOUS",
      "# Section A\n\nOld summary\n\n# Section B\n\nKeep me",
    );
    queueSlackApiResponse("canvases.edit", {
      body: canvasesEditOk(),
    });
    const state = createState();
    const tool = createSlackCanvasEditTool(testApp(), state);

    if (typeof tool.execute !== "function") {
      throw new Error("slackCanvasEdit execute function missing");
    }

    const result = await tool.execute(
      {
        canvas: "F0PREVIOUS",
        edits: [{ old_text: "Old summary", new_text: "New summary" }],
      },
      {},
    );

    const editCalls = getCapturedSlackApiCalls("canvases.edit");
    expect(editCalls).toHaveLength(1);
    expect(editCalls[0]?.params).toMatchObject({
      canvas_id: "F0PREVIOUS",
      changes: [
        {
          operation: "replace",
          document_content: {
            type: "markdown",
            markdown: "# Section A\n\nNew summary\n\n# Section B\n\nKeep me",
          },
        },
      ],
    });
    const change = editCalls[0]?.params["changes"] as
      | Array<Record<string, unknown>>
      | undefined;
    expect(change?.[0]).not.toHaveProperty("section_id");
    expect(result).toMatchObject({
      canvas_id: "F0PREVIOUS",
      replacements: 1,
      first_changed_line: 3,
    });
    expect((result as { diff: string }).diff).toContain("-3 Old summary");
    expect((result as { diff: string }).diff).toContain("+3 New summary");
  });

  it("edits a canvas served as Quip HTML and writes Markdown back", async () => {
    queueCanvasRead(
      "F0PREVIOUS",
      '<div class="quip-canvas-content"><h1 id="temp:C:T">Q4 [draft] notes_v1 &amp; more</h1>' +
        '<h2 id="temp:C:A">Rows</h2>' +
        '<div data-section-style="5"><ul id="temp:C:B"><li id="temp:C:C">' +
        '<span><lnk href="https://linear.app/getsentry/issue/NET-625">NET-625</lnk>' +
        " — <code>Docs</code> fix</span><br/></li></ul></div>" +
        '<div data-section-style="7"><ul id="temp:C:E">' +
        '<li id="temp:C:F" class="checked"><span>Done</span><br/></li>' +
        '<li id="temp:C:G" class=""><span>Open</span><br/></li></ul></div>' +
        '<p id="temp:C:D" class="line">Old summary</p></div>',
      "Q4 [draft] notes_v1 & more",
    );
    queueSlackApiResponse("canvases.edit", {
      body: canvasesEditOk(),
    });
    const tool = createSlackCanvasEditTool(testApp(), createState());

    if (typeof tool.execute !== "function") {
      throw new Error("slackCanvasEdit execute function missing");
    }

    await tool.execute(
      {
        canvas: "F0PREVIOUS",
        edits: [{ old_text: "Old summary", new_text: "New summary" }],
      },
      {},
    );

    const editCalls = getCapturedSlackApiCalls("canvases.edit");
    expect(editCalls[0]?.params).toMatchObject({
      changes: [
        {
          document_content: {
            markdown:
              "## Rows\n\n- [NET-625](https://linear.app/getsentry/issue/NET-625) — `Docs` fix\n\n- [x] Done\n- [ ] Open\n\nNew summary",
          },
        },
      ],
    });
  });

  it("applies multiple edits against the original canvas content in one write", async () => {
    queueCanvasRead(
      "F0PREVIOUS",
      "# A\n\nAlpha\n\n# B\n\nBeta\n\n# C\n\nGamma",
    );
    queueSlackApiResponse("canvases.edit", {
      body: canvasesEditOk(),
    });
    const state = createState();
    const tool = createSlackCanvasEditTool(testApp(), state);

    if (typeof tool.execute !== "function") {
      throw new Error("slackCanvasEdit execute function missing");
    }

    const result = await tool.execute(
      {
        canvas: "F0PREVIOUS",
        edits: [
          { old_text: "Alpha", new_text: "Alpha updated" },
          { old_text: "Gamma", new_text: "Gamma updated" },
        ],
      },
      {},
    );

    expect(result).toMatchObject({
      replacements: 2,
    });
    const editCalls = getCapturedSlackApiCalls("canvases.edit");
    expect(editCalls[0]?.params).toMatchObject({
      changes: [
        {
          operation: "replace",
          document_content: {
            markdown:
              "# A\n\nAlpha updated\n\n# B\n\nBeta\n\n# C\n\nGamma updated",
          },
        },
      ],
    });
  });

  it("returns an edit diff without unrelated heading normalization noise", async () => {
    queueCanvasRead(
      "F0PREVIOUS",
      "#### Deep heading\n\nOld summary\n\nKeep me",
    );
    queueSlackApiResponse("canvases.edit", {
      body: canvasesEditOk(),
    });
    const state = createState();
    const tool = createSlackCanvasEditTool(testApp(), state);

    if (typeof tool.execute !== "function") {
      throw new Error("slackCanvasEdit execute function missing");
    }

    const result = await tool.execute(
      {
        canvas: "F0PREVIOUS",
        edits: [{ old_text: "Old summary", new_text: "New summary" }],
      },
      {},
    );

    expect(result).toMatchObject({
      first_changed_line: 3,
      normalized_heading_count: 1,
    });
    const diff = (result as { diff: string }).diff;
    expect(diff).toContain(" 1 ### Deep heading");
    expect(diff).toContain("-3 Old summary");
    expect(diff).toContain("+3 New summary");
    expect(diff).not.toContain("#### Deep heading");
  });

  it("rejects missing exact text without writing to Slack", async () => {
    queueCanvasRead("F0PREVIOUS", "# Section\n\nOriginal");
    const state = createState();
    const tool = createSlackCanvasEditTool(testApp(), state);

    if (typeof tool.execute !== "function") {
      throw new Error("slackCanvasEdit execute function missing");
    }

    await expect(
      tool.execute(
        {
          canvas: "F0PREVIOUS",
          edits: [{ old_text: "Missing", new_text: "Replacement" }],
        },
        {},
      ),
    ).rejects.toThrow("Could not find");
    expect(getCapturedSlackApiCalls("canvases.edit")).toHaveLength(0);
  });

  it("rejects ambiguous exact text without writing to Slack", async () => {
    queueCanvasRead("F0PREVIOUS", "# A\n\nDuplicate\n\n# B\n\nDuplicate");
    const state = createState();
    const tool = createSlackCanvasEditTool(testApp(), state);

    if (typeof tool.execute !== "function") {
      throw new Error("slackCanvasEdit execute function missing");
    }

    await expect(
      tool.execute(
        {
          canvas: "F0PREVIOUS",
          edits: [{ old_text: "Duplicate", new_text: "Replacement" }],
        },
        {},
      ),
    ).rejects.toThrow("occurrences");
    expect(getCapturedSlackApiCalls("canvases.edit")).toHaveLength(0);
  });

  it("writes a full canvas body only through the explicit write tool", async () => {
    queueSlackApiResponse("canvases.edit", {
      body: canvasesEditOk(),
    });
    const state = createState();
    const tool = createSlackCanvasWriteTool(testApp(), state);

    if (typeof tool.execute !== "function") {
      throw new Error("slackCanvasWrite execute function missing");
    }

    const result = await tool.execute(
      {
        canvas: "F0PREVIOUS",
        content: "# Replacement\n\nNew body",
      },
      {},
    );

    expect(result).toMatchObject({
      canvas_id: "F0PREVIOUS",
    });
    const editCalls = getCapturedSlackApiCalls("canvases.edit");
    expect(editCalls).toHaveLength(1);
    expect(editCalls[0]?.params).toMatchObject({
      canvas_id: "F0PREVIOUS",
      changes: [
        {
          operation: "replace",
          document_content: {
            type: "markdown",
            markdown: "# Replacement\n\nNew body",
          },
        },
      ],
    });
  });
});
