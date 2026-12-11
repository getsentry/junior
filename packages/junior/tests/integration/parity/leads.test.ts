// A Space's Lead: the tools it lists, the child agents it starts for a
// member, and its Turns that no member sent, on each engine.
import { describe, expect, it } from "vitest";
import { DEFAULT_EVENT_WAIT_MS } from "@/config/bot";
import {
  SPARE_STEPS,
  calls,
  promptWith,
  startAgent,
} from "../../fixtures/agent-teams";
import {
  heldReply,
  messageTexts,
  type AgentPrompt,
  type AgentStep,
} from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const MEMBER_TEXT = "Check the deploys.";

const toolNames = (prompt: AgentPrompt | undefined) =>
  prompt?.tools.map(({ name }) => name);
const disabledTools = (prompt: AgentPrompt) =>
  [
    ...messageTexts(prompt)
      .join("\n")
      .matchAll(/^- `(\w+)`:/gm),
  ].map((match) => match[1]);

/**
 * A member asks their Lead for work, and the Lead starts the child `worker`
 * with `TASK-LEAD`. The child answers with `childStep`, and the Lead's Turn
 * for the child's result ends with `LEAD-FINAL`.
 */
async function leadWithWorker(engine: Engine, childStep: AgentStep | string) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.replyIn("LEAD-CHILD-DONE", "LEAD-FINAL", ...SPARE_STEPS);
  fixture.model.replyIn(
    "TASK-LEAD",
    childStep,
    "LEAD-CHILD-DONE",
    ...SPARE_STEPS,
  );
  fixture.model.reply(
    calls(startAgent({ task: "TASK-LEAD.", name: "worker" })),
    "Started.",
    ...SPARE_STEPS,
  );
  const lead = await fixture.createLead({ name: "Deploys" });
  await fixture.webMessage({ text: MEMBER_TEXT, conversationId: lead.leadId });
  return { fixture, ...lead };
}

async function settle(
  fixture: Awaited<ReturnType<typeof createEngineFixture>>,
) {
  await fixture.drain();
  await fixture.advanceTime(DEFAULT_EVENT_WAIT_MS / 1000);
  await fixture.drain();
}

describe.each(ENGINES)("Leads on %s", { timeout: 120_000 }, (engine) => {
  describe("agent-teams:lead-tool-list", () => {
    it("lists the steering tools and the tools that read and check on a member's Turn and on a child's result Turn", async () => {
      const { fixture } = await leadWithWorker(engine, "LEAD-CHILD-DONE");
      await settle(fixture);

      const prompts = fixture.model.agentPrompts();
      const member = toolNames(promptWith(prompts, MEMBER_TEXT));
      expect(member).toEqual(
        expect.arrayContaining([
          "startAgent",
          "listAgents",
          "bash",
          "loadSkill",
        ]),
      );
      expect(toolNames(promptWith(prompts, "LEAD-CHILD-DONE"))).toEqual(member);
    });

    // A fork child sends its Lead's tool list, so it reads the Lead's
    // prompt cache.
    it("lists the Lead's tools for a fork child", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.replyIn("TASK-FORK", "FORK-DONE", ...SPARE_STEPS);
      fixture.model.reply(
        calls(startAgent({ task: "TASK-FORK.", fork: true })),
        "Started.",
        ...SPARE_STEPS,
      );
      const { leadId } = await fixture.createLead({ name: "Deploys" });
      await fixture.webMessage({ text: MEMBER_TEXT, conversationId: leadId });
      await settle(fixture);

      const prompts = fixture.model.agentPrompts();
      const child = promptWith(prompts, "TASK-FORK")!;
      expect(child.tools).toEqual(prompts[0]!.tools);
      expect(child.system).toBe(prompts[0]!.system);
    });
  });

  describe("agent-teams:lead-runtime-turn-no-settings", () => {
    it("disables the settings tools on a Turn that no member sent", async () => {
      const { fixture } = await leadWithWorker(engine, "LEAD-CHILD-DONE");
      await settle(fixture);

      const prompts = fixture.model.agentPrompts();
      // A Lead lists its children's tools too, and cannot use these.
      const childOnly = [
        "joinConversation",
        "leaveConversation",
        "reportBlocked",
      ];
      expect(disabledTools(prompts[0]!)).toEqual(childOnly);
      const result = prompts.find(
        (prompt) =>
          messageTexts(prompt).some((text) => text.includes("<agent-result")) &&
          prompt.tools.some(({ name }) => name === "setConfiguration"),
      );
      // The first Turn's disabled tools come first in the history.
      expect(disabledTools(result!).slice(childOnly.length).sort()).toEqual(
        [
          ...childOnly,
          "moveConversationToSpace",
          "setConversationSpaceRoot",
          "updateSpace",
          "setConfiguration",
        ].sort(),
      );
    });
  });

  describe("agent-teams:lead-child-runs-as-member", () => {
    it("starts the member's work as a child in the Space that runs as the member", async () => {
      const { fixture, spaceId } = await leadWithWorker(
        engine,
        "LEAD-CHILD-DONE",
      );
      await settle(fixture);

      const child = promptWith(fixture.model.agentPrompts(), "TASK-LEAD");
      expect(messageTexts(child!).join("\n")).toMatch(
        /<actor>\n- user_name: alice\n/,
      );
      const [childId] = [
        ...messageTexts(
          promptWith(fixture.model.agentPrompts(), "LEAD-CHILD-DONE")!,
        )
          .join("\n")
          .matchAll(/<agent-result conversation_id="([^"]+)"/g),
      ].map((match) => match[1]);
      const record = (await (
        await fixture.webRequest(
          `/api/conversations/${encodeURIComponent(childId!)}`,
          {},
        )
      ).json()) as { space?: { id: string } | null };
      expect(record.space?.id).toBe(spaceId);
    });
  });

  describe("agent-teams:lead-final-text-posts-on-runtime-turn", () => {
    it("delivers the final text of a child's result Turn to the Space", async () => {
      const { fixture, leadId } = await leadWithWorker(
        engine,
        "LEAD-CHILD-DONE",
      );
      await settle(fixture);

      const replies = (await fixture.events(leadId))
        .filter(
          ({ type, payload }) =>
            type === "message" && payload["role"] === "assistant",
        )
        .map(({ payload }) => payload["content"] ?? payload["text"]);
      expect(replies).toEqual(["Started.", "LEAD-FINAL"]);
    });
  });

  describe("agent-teams:lead-stops-children", () => {
    it("rolls the child up into the Space, and stops it with the Lead", async () => {
      const held = heldReply("Held.");
      const { fixture, leadId, spaceId } = await leadWithWorker(
        engine,
        held.step,
      );
      const space = async () =>
        (
          (await (await fixture.webRequest("/api/spaces", {})).json()) as {
            spaces: Array<{ id: string; treeState?: string }>;
          }
        ).spaces.find(({ id }) => id === spaceId);
      let working: string | undefined;
      const ran = held.requested.then(async () => {
        working = (await space())?.treeState;
        await fixture.webRequest(
          `/api/conversations/${encodeURIComponent(leadId)}/stop`,
          { method: "POST" },
        );
        held.release();
      });
      await fixture.drain();
      await ran;
      await settle(fixture);

      expect(working).toBe("working");
      expect((await space())?.treeState).toBe("stopped");
      // The stopped child sends no request after its held one.
      expect(
        fixture.model
          .agentPrompts()
          .filter((prompt) => promptWith([prompt], "TASK-LEAD")),
      ).toHaveLength(1);
    });
  });
});
