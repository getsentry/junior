// Who can find and change an Automation from a Slack Turn, on each engine:
// anyone in the workspace manages a public-channel Automation from any
// channel, a DM Automation stays with its creator, and only the creator
// turns on creator credentials.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";
import {
  mentionAs,
  slackPeopleHaveOwnEmails,
} from "../../fixtures/slack-people";

const OTHER_USER_ID = "U0OTHER";
const OTHER_CHANNEL_ID = "C0OTHER";
const NOT_FOUND =
  "Automation was not found. Use searchAutomations to find its id. Automations in private channels and DMs can be managed only from there or by their creator.";

/** A deferred tool's call, through executeTool. Lazy args read ids later. */
const call = (
  name: string,
  args: Record<string, unknown> | (() => Record<string, unknown>),
): AgentStep => ({
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: () => ({
        tool_name: name,
        arguments: typeof args === "function" ? args() : args,
      }),
    },
  ],
});

const createWeekly = (instruction: string) =>
  call("createAutomation", {
    instruction,
    trigger: {
      type: "schedule",
      schedule: {
        kind: "recurring",
        frequency: "weekly",
        time: "09:00",
        weekdays: ["monday"],
        timezone: "UTC",
      },
    },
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

const automationSchema = z.object({
  automation: z.object({ id: z.string(), credential_mode: z.string() }),
});
const searchSchema = z.object({
  automations: z.array(z.object({ id: z.string() })),
});
const searchedIds = (result: unknown) =>
  searchSchema
    .parse(result)
    .automations.map(({ id }) => id)
    .sort();

describe.each(ENGINES)(
  "Automation access on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:auto-manage-access", () => {
      it("lets anyone manage a public-channel Automation from any channel, and keeps a DM Automation with its creator", async () => {
        slackPeopleHaveOwnEmails();
        const fixture = await createEngineFixture({ engine });
        const ids = { channel: "", dm: "" };
        fixture.model.reply(createWeekly("Post the team digest."), "Created.");
        await fixture.mention({ text: "schedule the digest", ts: "public" });
        await fixture.drain();
        fixture.model.reply(createWeekly("Post my own digest."), "Created.");
        await fixture.directMessage({ text: "schedule mine", ts: "dm" });
        await fixture.drain();
        const created = fixture.model.agentPrompts();
        ids.channel = automationSchema.parse(
          firstResult(created[1]),
        ).automation.id;
        ids.dm = automationSchema.parse(firstResult(created[3])).automation.id;

        // Another person, in another channel.
        fixture.model.reply(
          call("searchAutomations", {}),
          call("updateAutomation", () => ({
            automation_id: ids.channel,
            title: "Team digest",
          })),
          call("updateAutomation", () => ({
            automation_id: ids.dm,
            title: "Not mine",
          })),
          "Done.",
        );
        await mentionAs(fixture, {
          user: OTHER_USER_ID,
          channel: OTHER_CHANNEL_ID,
          text: "tidy the digests",
          ts: "other-person",
        });
        await fixture.drain();
        // The creator, in that other channel.
        fixture.model.reply(
          call("updateAutomation", () => ({
            automation_id: ids.dm,
            title: "My digest",
          })),
          call("searchAutomations", {}),
          "Done.",
        );
        await mentionAs(fixture, {
          user: TEST_USER_ID,
          channel: OTHER_CHANNEL_ID,
          text: "rename mine",
          ts: "creator-elsewhere",
        });
        await fixture.drain();
        // The other person, in the public Automation's channel.
        fixture.model.reply(
          call("searchAutomations", { scope: "current_conversation" }),
          call("deleteAutomation", () => ({ automation_id: ids.channel })),
          "Done.",
        );
        await mentionAs(fixture, {
          user: OTHER_USER_ID,
          channel: "C0TEST",
          text: "drop the digest here",
          ts: "other-here",
        });
        await fixture.drain();

        const results = fixture.model.agentPrompts().slice(5).map(firstResult);
        expect(searchedIds(results[0])).toEqual([ids.channel]);
        expect(results[1]).toMatchObject({
          automation: { id: ids.channel, title: "Team digest" },
        });
        expect(results[2]).toBe(NOT_FOUND);
        expect(results[4]).toMatchObject({
          automation: { id: ids.dm, title: "My digest" },
        });
        expect(searchedIds(results[5])).toEqual([ids.channel, ids.dm].sort());
        expect(searchedIds(results[7])).toEqual([ids.channel]);
        expect(results[8]).toMatchObject({
          automation_id: ids.channel,
          deleted: true,
        });
      });
    });

    describe("product-features:auto-credential-mode", () => {
      it("uses Junior's credentials, lets only the creator enable theirs, and drops them on another person's edit", async () => {
        slackPeopleHaveOwnEmails();
        const fixture = await createEngineFixture({ engine });
        let id = "";
        const onIt = (args: Record<string, unknown>) =>
          call("updateAutomation", () => ({ automation_id: id, ...args }));
        fixture.model.reply(createWeekly("Post the team digest."), "Created.");
        await fixture.mention({ text: "schedule the digest", ts: "create" });
        await fixture.drain();
        id = automationSchema.parse(
          firstResult(fixture.model.agentPrompts()[1]),
        ).automation.id;
        const otherPerson = async (ts: string) => {
          await mentionAs(fixture, {
            user: OTHER_USER_ID,
            channel: "C0TEST",
            text: "change the digest",
            ts,
          });
          await fixture.drain();
        };
        fixture.model.reply(onIt({ credential_mode: "creator" }), "Refused.");
        await otherPerson("other-enable");
        fixture.model.reply(onIt({ credential_mode: "creator" }), "Enabled.");
        await fixture.mention({ text: "use my credentials", ts: "creator" });
        await fixture.drain();
        fixture.model.reply(
          onIt({ instruction: "Post the team digest with links." }),
          "Changed.",
        );
        await otherPerson("other-edit");

        const prompts = fixture.model.agentPrompts();
        const mode = (index: number) =>
          automationSchema.parse(firstResult(prompts[index])).automation
            .credential_mode;
        expect(mode(1)).toBe("system");
        expect(firstResult(prompts[3])).toBe(
          "Only the scheduled automation creator can enable creator credential use.",
        );
        expect(mode(5)).toBe("creator");
        expect(mode(7)).toBe("system");
      });
    });
  },
);
