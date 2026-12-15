// Side-effect tools that run twice for one request, on each engine: a create
// call that runs again after its worker died, and a call that a later step
// of the Turn repeats with the same input.
import { createHash } from "node:crypto";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { juniorAutomations } from "@/db/schema/automations";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import { useAppContext } from "../../fixtures/app-context";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import {
  canvasesAccessSetOk,
  canvasesCreateOk,
  filesInfoOk,
  slackListsItemsCreateOk,
} from "../../fixtures/slack/factories/api";
import {
  getCapturedSlackApiCalls,
  queueSlackApiResponse,
} from "../../msw/handlers/slack-api";

const testApp = useAppContext();

const THREAD_TS = "1712345.000100";
// Past both engines' worker leases, so the heartbeat takes the work over.
const WORKER_LEASE_GONE_SECONDS = 601;

/** A deferred tool's call, through executeTool, with a fixed call id. */
const call = (
  name: string,
  args: Record<string, unknown>,
  id?: string,
): AgentStep => ({
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: { tool_name: name, arguments: args },
      ...(id ? { id } : undefined),
    },
  ],
});

/** The text of each tool result that the model read, in order. */
function toolResults(prompts: readonly AgentPrompt[]): string[] {
  return prompts.flatMap((prompt) => {
    const last = prompt.messages.at(-1);
    if (!last || typeof last.content === "string") return [];
    return last.content.flatMap((block) =>
      block["type"] === "tool_result" ? [String(block["content"])] : [],
    );
  });
}

const REMINDER = {
  instruction: "Post the release reminder.",
  trigger: {
    type: "schedule",
    schedule: {
      kind: "one_off",
      timing: { type: "after", value: 1, unit: "day" },
    },
  },
};
const REPLAY_SKIPPED =
  "This call was interrupted before its result was saved, so it may have run. Check its effect before you call it again.";

/** The ids of the stored Automations, sorted. */
async function automationIds(): Promise<string[]> {
  const rows = await testApp()
    .sql.db()
    .select({ id: juniorAutomations.id })
    .from(juniorAutomations);
  return rows.map((row) => row.id).sort();
}

describe.each(ENGINES)("tool replays on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:create-tool-replay-returns-existing", () => {
    it("makes one Automation when its worker dies after the create and the call runs again", async () => {
      let fixture!: Awaited<ReturnType<typeof createEngineFixture>>;
      let lost = false;
      // The worker dies after the create commits its Automation, before
      // the Turn saves the call's result.
      const crash = defineJuniorPlugin({
        manifest: {
          name: "crash",
          displayName: "Crash",
          description: "Kills the worker after the first create",
        },
        hooks: {
          afterToolExecute: async ({ tool }) => {
            if (tool.name !== "createAutomation" || lost) return;
            lost = true;
            await fixture.loseWorker();
          },
        },
      });
      fixture = await createEngineFixture({ engine, plugins: [crash] });
      const create = call("createAutomation", REMINDER, "toolu_create");
      // The model's next request repeats the call with its id, as a replay
      // of it does.
      fixture.model.reply(create, create, "Done.");
      await fixture.mention({ text: "Remind us tomorrow.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.advanceTime(WORKER_LEASE_GONE_SECONDS);
      await fixture.heartbeat();
      await fixture.drain();

      const automations = await automationIds();
      expect(lost).toBe(true);
      expect(automations).toHaveLength(1);
      // Main asks the model again with no result. Core does not run the
      // executeTool call again, and says that it may have run.
      const [automation] = automations;
      expect(toolResults(fixture.model.agentPrompts())).toEqual([
        ...(engine === "core" ? [REPLAY_SKIPPED] : []),
        expect.stringContaining(`"id":"${automation}"`),
      ]);
    });

    it("makes an Automation for each of two separate create calls", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        call("createAutomation", REMINDER, "toolu_first"),
        call("createAutomation", REMINDER, "toolu_second"),
        "Done.",
      );
      await fixture.mention({ text: "Remind us twice.", ts: THREAD_TS });
      await fixture.drain();

      const automations = await automationIds();
      expect(automations).toHaveLength(2);
      const returned = toolResults(fixture.model.agentPrompts()).map(
        (result) => /"id":"(sched_\w+)"/.exec(result)?.[1],
      );
      expect(returned.sort()).toEqual(automations);
    });
  });

  describe("tools-guardian:operation-key-dedupe", () => {
    it("creates a canvas once when a later step repeats the create with its keys in another order", async () => {
      mockGuardianModel(["allow", "allow"]);
      const fixture = await createEngineFixture({ engine });
      queueSlackApiResponse("canvases.create", {
        body: canvasesCreateOk({ canvasId: "F_CANVAS_1" }),
      });
      queueSlackApiResponse("canvases.access.set", {
        body: canvasesAccessSetOk(),
      });
      queueSlackApiResponse("files.info", {
        body: filesInfoOk({
          fileId: "F_CANVAS_1",
          permalink: "https://example.invalid/F_CANVAS_1",
        }),
      });
      fixture.model.reply(
        call("slackCanvasCreate", {
          title: "Weekly plan",
          markdown: "- item one",
        }),
        call("slackCanvasCreate", {
          markdown: "- item one",
          title: "Weekly plan",
        }),
        "Done.",
      );
      await fixture.mention({ text: "Make a plan canvas.", ts: THREAD_TS });
      await fixture.drain();

      const [first, second] = toolResults(fixture.model.agentPrompts()).map(
        (result) => JSON.parse(result) as Record<string, unknown>,
      );
      expect(first).toMatchObject({ canvas_id: "F_CANVAS_1" });
      expect(second).toEqual({ ...first, deduplicated: true });
      expect(getCapturedSlackApiCalls("canvases.create")).toHaveLength(1);
      expect(getCapturedSlackApiCalls("canvases.access.set")).toHaveLength(1);
    });

    it("creates a canvas once when a later step repeats a create with a body larger than an index row", async () => {
      mockGuardianModel(["allow", "allow"]);
      const fixture = await createEngineFixture({ engine });
      queueSlackApiResponse("canvases.create", {
        body: canvasesCreateOk({ canvasId: "F_CANVAS_1" }),
      });
      queueSlackApiResponse("canvases.access.set", {
        body: canvasesAccessSetOk(),
      });
      queueSlackApiResponse("files.info", {
        body: filesInfoOk({
          fileId: "F_CANVAS_1",
          permalink: "https://example.invalid/F_CANVAS_1",
        }),
      });
      // Postgres compresses a long key in an index row, so the body must not
      // repeat for its key to stay past the 2,704-byte row limit.
      const markdown = Array.from({ length: 120 }, (_, line) =>
        createHash("sha256").update(String(line)).digest("hex"),
      ).join("\n");
      const create = call("slackCanvasCreate", { title: "Report", markdown });
      fixture.model.reply(create, create, "Done.");
      await fixture.mention({ text: "Make a report canvas.", ts: THREAD_TS });
      await fixture.drain();

      const [first, second] = toolResults(fixture.model.agentPrompts()).map(
        (result) => JSON.parse(result) as Record<string, unknown>,
      );
      expect(first).toMatchObject({ canvas_id: "F_CANVAS_1" });
      expect(second).toEqual({ ...first, deduplicated: true });
      expect(getCapturedSlackApiCalls("canvases.create")).toHaveLength(1);
    });

    it("adds list items once when a later step repeats the add", async () => {
      mockGuardianModel(["allow", "allow"]);
      const fixture = await createEngineFixture({ engine });
      queueSlackApiResponse("files.info", {
        body: {
          ok: true,
          file: {
            id: "F_LIST_1",
            list_metadata: {
              schema: [
                {
                  id: "COL_TITLE",
                  key: "task",
                  name: "Task",
                  type: "rich_text",
                  is_primary_column: true,
                },
              ],
            },
          },
        },
      });
      queueSlackApiResponse("slackLists.items.create", {
        body: slackListsItemsCreateOk({ itemId: "item-1" }),
      });
      queueSlackApiResponse("slackLists.items.create", {
        body: slackListsItemsCreateOk({ itemId: "item-2" }),
      });
      const add = call("slackListAddItems", {
        list_id: "F_LIST_1",
        items: ["Ship patch", "Run test"],
      });
      fixture.model.reply(add, add, "Done.");
      await fixture.mention({ text: "Add the tasks.", ts: THREAD_TS });
      await fixture.drain();

      const [first, second] = toolResults(fixture.model.agentPrompts()).map(
        (result) => JSON.parse(result) as Record<string, unknown>,
      );
      expect(first).toEqual({
        list_id: "F_LIST_1",
        created_item_ids: ["item-1", "item-2"],
        created_count: 2,
      });
      expect(second).toEqual({ ...first, deduplicated: true });
      expect(getCapturedSlackApiCalls("slackLists.items.create")).toHaveLength(
        2,
      );
    });
  });
});
