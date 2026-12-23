import { describe, expect, it } from "vitest";
import * as z from "zod";
import { toolResults } from "../fixtures/agent-teams";
import { createEngineFixture } from "../fixtures/engine";

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});

async function resultsOf(
  ...calls: Array<ReturnType<typeof call>>
): Promise<string[]> {
  return await resultsWithDecision([], ...calls);
}

async function resultsWithDecision(
  decisions: Array<Record<string, unknown>>,
  ...calls: Array<ReturnType<typeof call>>
): Promise<string[]> {
  const fixture = await createEngineFixture();
  fixture.model.decide(...decisions);
  fixture.model.reply(...calls, "Done.");
  await fixture.mention({ text: "Check the inbox.", ts: "1712345.000100" });
  await fixture.drain();
  return fixture.model
    .agentPrompts()
    .slice(1)
    .map((prompt) => String(toolResults(prompt)[0]));
}

const searchResultSchema = z.object({
  total_matches: z.number(),
  sources: z.array(z.object({ id: z.string() })),
  tools: z.array(
    z.object({
      tool_name: z.string(),
      input_schema: z.unknown().optional(),
      params: z.string().optional(),
    }),
  ),
});

const searched = (text: string) => searchResultSchema.parse(JSON.parse(text));

describe("tool catalog", { timeout: 60_000 }, () => {
  describe("tools-guardian:execute-tool-runs-catalog", () => {
    it("runs a catalog tool by its exact name with its arguments", async () => {
      expect(
        await resultsOf(
          call("executeTool", {
            tool_name: "searchInboxItems",
            arguments: {},
          }),
        ),
      ).toEqual(['{"count":0,"items":[]}']);
    });
  });

  describe("tools-guardian:execute-tool-unknown-name", () => {
    it("names the close catalog tool and the next call", async () => {
      expect(
        await resultsOf(
          call("executeTool", { tool_name: "searchInboxItem", arguments: {} }),
        ),
      ).toEqual([
        "`searchInboxItem` is not a catalog tool. Did you mean `searchInboxItems`? Call executeTool again with the exact name as tool_name.",
      ]);
    });
  });

  describe("tools-guardian:execute-tool-bad-arguments", () => {
    it("fails arguments that miss the tool's schema with its expected arguments, or that are not an object", async () => {
      const badArguments = { item_id: "inbox_1", status: "done" };
      const mismatch = [
        'Invalid tool arguments: id: Invalid input: expected string, received undefined; root: Unrecognized key: "item_id".',
        'Expected arguments: id: string, questions?: ({ question: string, header: string, options: { label: string, description: string }[], multiSelect?: boolean | null })[] | null, thread_ids?: string[] | null, status?: "done" | "dismissed" | null, reason?: string | null',
      ].join(" ");
      const [executed, scripted, notObject] = await resultsOf(
        call("executeTool", {
          tool_name: "updateInboxItem",
          arguments: badArguments,
        }),
        call("codemode", {
          code: `try { await tools.updateInboxItem(${JSON.stringify(badArguments)}); } catch (error) { return error.message; }`,
        }),
        call("executeTool", {
          tool_name: "searchInboxItems",
          arguments: "ten",
        }),
      );

      expect(executed).toBe(mismatch);
      expect(scripted).toContain(`Return value:\n${mismatch}`);
      expect(notObject).toBe(
        "Invalid tool arguments: arguments: executeTool arguments must be an object when provided",
      );
    });
  });

  describe("tools-guardian:missing-direct-tool-explained", () => {
    it("tells a direct call to a catalog tool to use executeTool", async () => {
      expect(await resultsOf(call("searchInboxItems", {}))).toEqual([
        "`searchInboxItems` is a catalog tool, not in your tool list. Call executeTool with tool_name `searchInboxItems` and the same arguments.",
      ]);
    });
  });

  describe("tools-guardian:search-tools-by-source", () => {
    it("lists a source's tools by name, and no tools for an unknown source", async () => {
      const [inbox, unknown] = (
        await resultsOf(
          call("searchTools", { source: "inbox" }),
          call("searchTools", { source: "nope" }),
        )
      ).map(searched);

      expect(inbox?.tools).toEqual([
        expect.objectContaining({ tool_name: "searchInboxItems" }),
        expect.objectContaining({ tool_name: "updateInboxItem" }),
      ]);
      expect(inbox?.tools.some((tool) => tool.input_schema)).toBe(false);
      expect(unknown?.tools).toEqual([]);
      expect(unknown?.sources.map((source) => source.id)).toContain("inbox");
    });
  });

  describe("tools-guardian:search-tools-ranked", () => {
    it("gives the best match its full schema and the rest their params", async () => {
      const [result] = (
        await resultsWithDecision(
          [{ tool: { tool_0: 0.7, tool_1: 0.2, none: 0.1 } }],
          call("searchTools", { query: "search inbox items", source: "inbox" }),
        )
      ).map(searched);

      expect(result?.tools.map((tool) => tool.tool_name)).toEqual([
        "searchInboxItems",
        "updateInboxItem",
      ]);
      expect(result?.tools[0]?.input_schema).toBeDefined();
      expect(result?.tools[1]?.input_schema).toBeUndefined();
      expect(result?.tools[1]?.params).toBeDefined();
    });
  });

  describe("tools-guardian:catalog-excludes-model-only", () => {
    it("finds no model-only runtime tool in the catalog", async () => {
      const modelOnly = [
        "reply",
        "noReply",
        "reportBlocked",
        "messageAgent",
        "codemode",
        "executeTool",
      ];
      const [result] = (
        await resultsWithDecision(
          [{ tool: null }],
          call("searchTools", { query: modelOnly.join(" "), max_results: 20 }),
        )
      ).map(searched);

      expect(result?.tools.length).toBeGreaterThan(0);
      expect(
        result?.tools.filter((tool) => modelOnly.includes(tool.tool_name)),
      ).toEqual([]);
    });
  });
});
