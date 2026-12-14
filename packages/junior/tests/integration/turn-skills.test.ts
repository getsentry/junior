import type { AssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import {
  getPersistedSandboxState,
  getPersistedThreadState,
} from "@/chat/runtime/thread-state";
import {
  modelCalls,
  setModelReplies,
  systemPromptOf,
} from "../fixtures/ai-emulator";
import { createAssistantMessage } from "../fixtures/model-stream";
import { installTestSkills, writeTestSkill } from "../fixtures/skill-dirs";
import {
  createTurnHarness,
  hostTurnTools,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

let harness: TurnHarness;
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  await harness.close();
  // Each install restores the skills that it replaced, so undo the last
  // install first.
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

const RELEASE_NOTES = {
  name: "release-notes",
  description: "Write release notes.",
  body: "Write them from the merged pull requests.",
};
const DEPLOY_CHECKLIST = {
  name: "deploy-checklist",
  description: "Check a deploy.",
  body: "Check the canary first.",
  disableModelInvocation: true,
};

/** Install `skills` and return the test app that reads them. */
async function useSkills(skills: Parameters<typeof installTestSkills>[1]) {
  const installed = await installTestSkills(testApp(), skills);
  cleanups.push(installed.remove);
  return installed.app;
}

function loadSkillCall(skillName: string, id: string): AssistantMessage {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name: "loadSkill", arguments: { skill_name: skillName }, id }],
  });
}

function reply(text: string): AssistantMessage {
  return createAssistantMessage({ type: "text", text });
}

/** Runs one Turn whose model loads `skillName`, then answers. */
async function runLoadSkillTurn(text: string, skillName: string, id: string) {
  await setModelReplies([loadSkillCall(skillName, id), reply("Done.")]);
  const { turnId } = await harness.send({ text });
  await harness.runUntilIdle();
  await expect(harness.turn(turnId)).resolves.toMatchObject({
    state: "completed",
  });
  const history = await harness.history();
  return history.find(
    (message) => message.role === "toolResult" && message.toolCallId === id,
  );
}

/** The capability sections of each stored system message, oldest first. */
async function storedSections() {
  return (await harness.history()).flatMap((message) =>
    message.role === "system" ? [message.sections ?? {}] : [],
  );
}

describe("the skills of a core Turn", () => {
  it("loads a skill that the request fits from the host, with no sandbox", async () => {
    const app = await useSkills([RELEASE_NOTES]);
    harness = await createTurnHarness(app, {
      tools: hostTurnTools(app),
    });

    const result = await runLoadSkillTurn(
      "Write the release notes.",
      "release-notes",
      "call-1",
    );

    expect(result).toMatchObject({
      toolName: "loadSkill",
      isError: false,
      details: {
        skill_name: "release-notes",
        description: "Write release notes.",
        skill_dir: "/vercel/sandbox/skills/release-notes",
        working_directory: "/vercel/sandbox/skills/release-notes",
        location: "/vercel/sandbox/skills/release-notes/SKILL.md",
        instructions: expect.stringContaining(
          "Write them from the merged pull requests.",
        ),
      },
    });
    expect(
      getPersistedSandboxState(
        await getPersistedThreadState(app, harness.conversationId),
      ),
    ).toBeUndefined();
  });

  it("returns the schemas of the deferred catalog tools that a skill lists, and only those", async () => {
    const app = await useSkills([
      {
        ...RELEASE_NOTES,
        // `systemTime` is direct. `addReaction` is disabled: this Turn has
        // no Slack message to react to. `notATool` is no tool of this Turn.
        tools: [
          "listAutomationRuns",
          "systemTime",
          "addReaction",
          "notATool",
          "searchConversationEvents",
        ],
      },
    ]);
    harness = await createTurnHarness(app, {
      tools: hostTurnTools(app),
    });

    const result = await runLoadSkillTurn(
      "Write the release notes.",
      "release-notes",
      "call-1",
    );

    // An array in `toMatchObject` matches only at the same length.
    expect(result).toMatchObject({
      toolName: "loadSkill",
      isError: false,
      details: {
        tools: [
          {
            tool_name: "listAutomationRuns",
            description: expect.any(String),
            input_schema: {
              type: "object",
              properties: expect.objectContaining({
                after: expect.any(Object),
              }),
            },
          },
          { tool_name: "searchConversationEvents" },
        ],
      },
    });
  });

  it("fails an unknown skill with an error that names the loadable skills", async () => {
    const app = await useSkills([RELEASE_NOTES, DEPLOY_CHECKLIST]);
    harness = await createTurnHarness(app, {
      tools: hostTurnTools(app),
    });

    const result = await runLoadSkillTurn(
      "Write the changelog.",
      "changelog",
      "call-1",
    );

    expect(result).toMatchObject({ toolName: "loadSkill", isError: true });
    const text = JSON.stringify(result?.content);
    expect(text).toContain("Unknown skill: changelog");
    expect(text).toContain("release-notes");
    expect(text).not.toContain("deploy-checklist");
  });

  it("loads a manual-only skill only after a person invokes it, then for the rest of the Conversation", async () => {
    const app = await useSkills([DEPLOY_CHECKLIST]);
    harness = await createTurnHarness(app, {
      tools: hostTurnTools(app),
    });

    const plainWords = await runLoadSkillTurn(
      "Use the deploy-checklist skill.",
      "deploy-checklist",
      "call-1",
    );
    const invoked = await runLoadSkillTurn(
      "$deploy-checklist for the snuba deploy.",
      "deploy-checklist",
      "call-2",
    );
    const later = await runLoadSkillTurn(
      "Check the next deploy too.",
      "deploy-checklist",
      "call-3",
    );

    expect(plainWords).toMatchObject({ isError: true });
    expect(invoked).toMatchObject({
      isError: false,
      details: { skill_name: "deploy-checklist" },
    });
    expect(later).toMatchObject({
      isError: false,
      details: { skill_name: "deploy-checklist" },
    });
  });

  it("does not unlock a manual-only skill from text that no person typed", async () => {
    const app = await useSkills([DEPLOY_CHECKLIST]);
    harness = await createTurnHarness(app, {
      tools: hostTurnTools(app),
    });
    await setModelReplies([
      loadSkillCall("deploy-checklist", "call-1"),
      reply("Done."),
    ]);

    const { turnId } = await harness.send({
      text: "Check the deploy.",
      runtimeInput: { text: "$deploy-checklist" },
    });
    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(await harness.history()).toContainEqual(
      expect.objectContaining({ toolCallId: "call-1", isError: true }),
    );
  });

  it("lists the model's skills in the system prompt, and sends a changed list once", async () => {
    const app = await useSkills([RELEASE_NOTES, DEPLOY_CHECKLIST]);
    harness = await createTurnHarness(app, {
      tools: hostTurnTools(app),
    });
    await setModelReplies([reply("One."), reply("Two.")]);
    await harness.send({ text: "First." });
    await harness.runUntilIdle();
    await harness.send({ text: "Second." });
    await harness.runUntilIdle();

    const [first] = await modelCalls();
    expect(systemPromptOf(first)).toContain("- release-notes: ");
    expect(systemPromptOf(first)).not.toContain("deploy-checklist");
    const unchanged = await storedSections();
    expect(unchanged).toHaveLength(1);
    expect(unchanged[0]?.["available-skills"]).toContain("- release-notes: ");

    // A deploy adds a skill.
    await writeTestSkill(app.config.skills.dirs[0]!, {
      name: "triage",
      // A YAML block scalar: the description has line breaks.
      description: "|\n  Triage an issue.\n  Use it for new bugs.",
      body: "Triage it.",
    });
    // A deploy starts a new instance, which has discovered no skills yet.
    delete app.skillDiscovery.entry;
    const triage = await runLoadSkillTurn(
      "Triage this issue.",
      "triage",
      "call-1",
    );

    expect(triage).toMatchObject({ isError: false });
    const changed = await storedSections();
    expect(changed).toHaveLength(2);
    expect(Object.keys(changed[1]!)).toEqual(["available-skills"]);
    expect(changed[1]?.["available-skills"]).toContain(
      "\n- triage: Triage an issue. Use it for new bugs.\n",
    );
  });
});
