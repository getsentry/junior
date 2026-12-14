// The Automation tools and updateUserCustomization, called by a Turn on
// each engine: create, schedule checks, pause, resume, run now, delete.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const WEEKLY = {
  kind: "recurring",
  frequency: "weekly",
  time: "09:00",
  weekdays: ["monday"],
  timezone: "America/Los_Angeles",
};
const SCHEDULE_TEXT = "Every week on Monday at 09:00 (America/Los_Angeles)";

/** A deferred tool's call, through executeTool. */
const call = (name: string, args: Record<string, unknown>): AgentStep => ({
  text: "",
  toolCalls: [
    { name: "executeTool", arguments: { tool_name: name, arguments: args } },
  ],
});

const createDigest = (schedule: Record<string, unknown>) =>
  call("createAutomation", {
    instruction: "Digest: Summarize open issues.",
    trigger: { type: "schedule", schedule },
  });

interface ToolRun {
  content: string;
  isError: unknown;
}

function firstResult(prompt: AgentPrompt): ToolRun | undefined {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return (
    block && { content: String(block["content"]), isError: block["is_error"] }
  );
}

const automationResultSchema = z.object({
  automation: z.object({
    id: z.string(),
    status: z.string(),
    schedule: z.string(),
    task: z.object({ kind: z.string(), instruction: z.string() }),
  }),
});
const automation = (run: ToolRun | undefined) =>
  automationResultSchema.parse(JSON.parse(run!.content)).automation;

/** A Slack thread whose first Turn runs `steps`; returns its results. */
async function slackTurn(engine: Engine, steps: AgentStep[]) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply(...steps, "Done.");
  await fixture.mention({ text: "set up the digest", ts: THREAD_TS });
  await fixture.drain();
  return {
    fixture,
    results: fixture.model.agentPrompts().slice(1).map(firstResult),
  };
}

describe.each(ENGINES)(
  "Automation tools on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:auto-schedule-validation", () => {
      it("creates a structured weekly schedule and refuses malformed ones", async () => {
        const { results } = await slackTurn(engine, [
          createDigest(WEEKLY),
          createDigest({
            kind: "one_off",
            timing: { type: "at", date: "05/25/2026", time: "09:00" },
          }),
          createDigest({
            kind: "recurring",
            frequency: "hourly",
            time: "09:00",
          }),
          createDigest({
            kind: "recurring",
            frequency: "weekly",
            time: "09:00",
          }),
        ]);

        expect(automation(results[0])).toMatchObject({
          status: "active",
          schedule: SCHEDULE_TEXT,
          task: {
            kind: "instruction",
            instruction: "Digest: Summarize open issues.",
          },
        });
        // Each error then lists the tool's expected arguments.
        const refused = (message: string) => ({
          content: expect.stringContaining(`${message} Expected arguments: `),
          isError: true,
        });
        expect(results.slice(1)).toEqual([
          refused(
            "Invalid tool arguments: trigger.schedule.timing.date: Use a local date in YYYY-MM-DD format.",
          ),
          refused("Invalid tool arguments: trigger.schedule: Invalid input."),
          refused(
            "Invalid tool arguments: trigger.schedule.weekdays: Weekly schedules require weekdays.",
          ),
        ]);
      });
    });

    describe("product-features:auto-manage-update-pause-resume-delete", () => {
      it("pauses, resumes, reschedules and deletes the same Automation, and refuses a bad trigger", async () => {
        const { fixture, results } = await slackTurn(engine, [
          createDigest(WEEKLY),
        ]);
        const id = automation(results[0]).id;
        fixture.model.reply(
          call("updateAutomation", { automation_id: id, status: "paused" }),
          call("updateAutomation", { automation_id: id, status: "active" }),
          call("updateAutomation", {
            automation_id: id,
            trigger: { type: "event", event_type: "deploy.finished" },
          }),
          call("updateAutomation", {
            automation_id: id,
            trigger: {
              type: "schedule",
              schedule: { ...WEEKLY, time: "10:30" },
            },
          }),
          call("searchAutomations", {}),
          call("deleteAutomation", { automation_id: id }),
          call("searchAutomations", {}),
          "Managed.",
        );
        await fixture.mention({
          text: "manage it",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        const managed = fixture.model.agentPrompts().slice(3).map(firstResult);

        expect(automation(managed[0])).toMatchObject({ id, status: "paused" });
        expect(automation(managed[1])).toMatchObject({ id, status: "active" });
        expect(managed[2]).toMatchObject({ isError: true });
        expect(managed[2]!.content).toContain(
          "Invalid tool arguments: trigger",
        );
        expect(automation(managed[3])).toMatchObject({
          id,
          schedule: "Every week on Monday at 10:30 (America/Los_Angeles)",
        });
        expect(
          z
            .object({ automations: z.array(z.object({ id: z.string() })) })
            .parse(JSON.parse(managed[4]!.content))
            .automations.map((each) => each.id),
        ).toEqual([id]);
        expect(JSON.parse(managed[5]!.content)).toMatchObject({
          automation_id: id,
          deleted: true,
        });
        expect(managed[6]).toEqual({
          content: '{"truncated":false,"automations":[]}',
          isError: false,
        });
      });
    });

    describe("product-features:auto-run-now", () => {
      it("refuses to run a paused Automation now, and runs an active one", async () => {
        const { fixture, results } = await slackTurn(engine, [
          createDigest(WEEKLY),
        ]);
        const id = automation(results[0]).id;
        fixture.model.reply(
          call("updateAutomation", { automation_id: id, status: "paused" }),
          call("runAutomationNow", { automation_id: id }),
          call("updateAutomation", { automation_id: id, status: "active" }),
          call("runAutomationNow", { automation_id: id }),
          "Ran.",
        );
        await fixture.mention({
          text: "run it now",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();
        const runs = fixture.model.agentPrompts().slice(3).map(firstResult);

        expect(runs[1]).toEqual({
          content:
            "Scheduled automation must be active before it can be run now.",
          isError: true,
        });
        expect(automation(runs[2])).toMatchObject({
          id,
          status: "active",
          schedule: SCHEDULE_TEXT,
        });
        expect(JSON.parse(runs[3]!.content)).toMatchObject({
          automation: { id, status: "active" },
        });
      });
    });

    describe("product-features:auto-skill-param-lists-skills", () => {
      it("lists each installed skill in the skill input of createAutomation", async () => {
        const fixture = await createEngineFixture({
          engine,
          skills: [
            {
              name: "weekly-digest",
              description: "Post the weekly digest.",
              body: "Steps.",
            },
            {
              name: "manual-digest",
              description: "Post the manual digest.",
              body: "Steps.",
              disableModelInvocation: true,
            },
          ],
        });
        fixture.model.reply(
          {
            text: "",
            toolCalls: [
              {
                name: "searchTools",
                arguments: { query: "createAutomation" },
              },
            ],
          },
          "Done.",
        );
        await fixture.mention({ text: "set up the digest", ts: THREAD_TS });
        await fixture.drain();

        // The first result has the tool's full input schema.
        const found = firstResult(fixture.model.agentPrompts()[1]!)!.content;
        expect(found).toContain('"tool_name":"createAutomation"');
        expect(found).toContain("manual-digest (manual only), weekly-digest.");
      });
    });

    describe("product-features:user-customization-tool", () => {
      it("saves the person's own customization from their dashboard Turn", async () => {
        const fixture = await createEngineFixture({
          engine,
          experimental: { "user-customization": true },
        });
        fixture.model.reply(
          call("updateUserCustomization", { customization: "Be brief." }),
          "Saved.",
        );
        await fixture.webMessage({ text: "remember to be brief" });
        await fixture.drain();
        const saved = await fixture.webRequest("/api/user-customization", {
          method: "GET",
        });

        expect(firstResult(fixture.model.agentPrompts()[1]!)).toEqual({
          content: '{"customization":"Be brief."}',
          isError: false,
        });
        expect(await saved.json()).toEqual({ customization: "Be brief." });
      });
    });
  },
);
