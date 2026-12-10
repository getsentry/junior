// Automation management from Slack Turns on each engine: the timezone that
// a schedule without one uses, moving an Automation to another Slack
// Conversation, and the report of a trigger whose plugin is gone.
import { githubPlugin } from "@sentry/junior-github";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { usersInfoOk } from "../../fixtures/slack/factories/api";
import { mswServer } from "../../msw/server";

/** A deferred tool's call, through executeTool. */
const call = (name: string, args: Record<string, unknown>): AgentStep => ({
  text: "",
  toolCalls: [
    { name: "executeTool", arguments: { tool_name: name, arguments: args } },
  ],
});

/** The first tool result of the prompt's last message, parsed. */
function firstResult(prompt: AgentPrompt | undefined): unknown {
  const last = prompt?.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  const content = String(block?.["content"]);
  try {
    return JSON.parse(content);
  } catch {
    return content;
  }
}

const idSchema = z.object({ automation: z.object({ id: z.string() }) });

// A one-off schedule with no timezone, so the creator's timezone sets it.
const createAt9 = call("createAutomation", {
  instruction: "Post the agenda.",
  outcomes: [{ action: "send_message", destination: "current_conversation" }],
  trigger: {
    type: "schedule",
    schedule: {
      kind: "one_off",
      timing: { type: "at", date: "2030-05-27", time: "09:00" },
    },
  },
});

/** Slack's profile of each user now has `tz`. */
function slackTimezone(tz: string) {
  mswServer.use(
    http.get("https://slack.com/api/users.info", ({ request }) =>
      HttpResponse.json(
        usersInfoOk({
          userId: new URL(request.url).searchParams.get("user") ?? undefined,
          tz,
        }),
      ),
    ),
  );
}

// Slack's profile cache keeps an answer for five minutes.
const PROFILE_CACHE_SECONDS = 301;

describe.each(ENGINES)(
  "Automation management on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:auto-schedule-timezone", () => {
      it("uses the creator's Slack timezone, then the one saved on their user", async () => {
        const fixture = await createEngineFixture({ engine });
        await fixture.linkSlackUser();
        slackTimezone("America/New_York");
        fixture.model.reply(createAt9, "Done.", createAt9, "Done.");
        await fixture.mention({ text: "schedule it", ts: "slack-zone" });
        await fixture.drain();
        // Slack now has no valid timezone, so the saved one wins.
        slackTimezone("Not/AZone");
        await fixture.advanceTime(PROFILE_CACHE_SECONDS);
        await fixture.mention({ text: "schedule it", ts: "saved-zone" });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        const newYork = {
          automation: {
            next_run_at: "2030-05-27T13:00:00.000Z",
            timezone: "America/New_York",
          },
        };
        expect(firstResult(prompts[1])).toMatchObject(newYork);
        expect(firstResult(prompts[3])).toMatchObject(newYork);
      });

      it("uses JUNIOR_TIMEZONE when the creator has no timezone", async () => {
        vi.stubEnv("JUNIOR_TIMEZONE", "Asia/Tokyo");
        const fixture = await createEngineFixture({ engine });
        slackTimezone("");
        fixture.model.reply(createAt9, "Done.");
        await fixture.mention({ text: "schedule it", ts: "no-zone" });
        await fixture.drain();

        expect(firstResult(fixture.model.agentPrompts()[1])).toMatchObject({
          automation: {
            next_run_at: "2030-05-27T00:00:00.000Z",
            timezone: "Asia/Tokyo",
          },
        });
      });
    });

    describe("product-features:auto-move-destination", () => {
      it("moves a channel's Automation to the DM that asks, and lists it only there", async () => {
        const fixture = await createEngineFixture({ engine });
        let id = "";
        // A call on the Automation that the first Turn created.
        const onIt = (name: string, args: Record<string, unknown> = {}) => ({
          text: "",
          toolCalls: [
            {
              name: "executeTool",
              arguments: () => ({
                tool_name: name,
                arguments: { automation_id: id, ...args },
              }),
            },
          ],
        });
        fixture.model.reply(createAt9, "Created.");
        await fixture.mention({ text: "schedule it", ts: "source" });
        await fixture.drain();
        id = idSchema.parse(firstResult(fixture.model.agentPrompts()[1]))
          .automation.id;
        fixture.model.reply(
          onIt("updateAutomation", { destination: "current_conversation" }),
          call("searchAutomations", { scope: "current_conversation" }),
          onIt("runAutomationNow"),
          "Moved.",
        );
        await fixture.directMessage({ text: "post it here", ts: "target" });
        await fixture.drain();
        // Its next run posts in the DM.
        fixture.model.reply({
          text: "",
          toolCalls: [
            { name: "reply", arguments: { text: "Agenda: planning." } },
          ],
        });
        await fixture.heartbeat();
        await fixture.drain();
        fixture.model.reply(
          call("searchAutomations", { scope: "current_conversation" }),
          "None here.",
        );
        await fixture.mention({
          text: "anything here?",
          ts: "source-later",
          threadTs: "source",
        });
        await fixture.drain();

        const prompts = fixture.model.agentPrompts();
        expect(firstResult(prompts[3])).toMatchObject({
          automation: {
            id,
            destination: { channel: "D0TEST" },
            conversation_access: { audience: "direct", visibility: "private" },
            credential_mode: "system",
          },
        });
        expect(firstResult(prompts[4])).toMatchObject({
          automations: [{ id }],
        });
        expect(firstResult(prompts[8])).toMatchObject({ automations: [] });
        expect(fixture.slackMessages()).toContainEqual({
          channel: "D0TEST",
          text: expect.stringContaining("Agenda: planning."),
        });
      });
    });

    describe("product-features:auto-event-trigger-unavailable", () => {
      it("reports that a stored event trigger cannot run once its plugin is gone", async () => {
        vi.stubEnv("GITHUB_WEBHOOK_SECRET", "test-secret");
        const withGitHub = await createEngineFixture({
          engine,
          plugins: [githubPlugin()],
        });
        withGitHub.model.reply(
          call("createAutomation", {
            instruction: "Address the requested changes.",
            trigger: {
              type: "event",
              namespace: "github",
              label: "GitHub PR getsentry/junior#1174",
              events: ["pull_request.review.changes_requested"],
              match: { repo: "getsentry/junior", pull_request: 1174 },
            },
          }),
          "Created.",
        );
        await withGitHub.mention({ text: "watch the PR", ts: "create" });
        await withGitHub.drain();
        const created = firstResult(withGitHub.model.agentPrompts()[1]);
        // The next deploy has no GitHub plugin.
        const withoutGitHub = await createEngineFixture({ engine });
        withoutGitHub.model.reply(call("searchAutomations", {}), "Listed.");
        await withoutGitHub.mention({ text: "list them", ts: "list" });
        await withoutGitHub.drain();

        expect(firstResult(withoutGitHub.model.agentPrompts()[1])).toEqual(
          expect.objectContaining({
            automations: [
              expect.objectContaining({
                id: idSchema.parse(created).automation.id,
                trigger: expect.objectContaining({
                  available: false,
                  problems: ["The plugin for this source is not enabled."],
                }),
              }),
            ],
          }),
        );
      });
    });
  },
);
