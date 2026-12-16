import { messageTexts, type AgentPrompt, type AgentStep } from "./ai-gateway";
import { createEngineFixture, type Engine } from "./engine";

export const THREAD_TS = "1712345.000100";
export const PERSON_TEXT = "delegate the checks";

export const startAgent = (args: Record<string, unknown>) => ({
  name: "startAgent",
  arguments: args,
});

export const messageAgent = (to: string, text: string) => ({
  name: "messageAgent",
  arguments: { to, text },
});

export const listAgents = {
  name: "executeTool",
  arguments: { tool_name: "listAgents", arguments: {} },
};

export const executeTool = (
  toolName: string,
  args: (prompt: AgentPrompt) => Record<string, unknown>,
) => ({
  name: "executeTool",
  arguments: (prompt: AgentPrompt) => ({
    tool_name: toolName,
    arguments: args(prompt),
  }),
});

export const resultChild = (prompt: AgentPrompt) => ({
  thread_id: JSON.parse(toolResults(prompt)[0]!).thread_id,
});

export const calls = (
  ...toolCalls: AgentStep["toolCalls"] & {}
): AgentStep => ({
  text: "",
  toolCalls,
});

export const callEach = (
  direct: readonly string[],
  deferred: readonly string[] = [],
) =>
  calls(
    ...direct.map((name) => ({ name, arguments: {} })),
    ...deferred.map((name) => ({
      name: "executeTool",
      arguments: { tool_name: name, arguments: {} },
    })),
  );

const DISABLED_RESULT =
  /^(\S+) is disabled in this Turn\. ([\s\S]*) Do not call it again in this Turn\.$/;

export function disabledResults(prompt: AgentPrompt | undefined) {
  return Object.fromEntries(
    toolResults(prompt).flatMap((text) => {
      const match = DISABLED_RESULT.exec(text);
      return match ? [[match[1]!, match[2]!]] : [];
    }),
  );
}

export const SPARE_STEPS = ["Noted.", "Noted.", "Noted."];

export function toolResults(prompt: AgentPrompt | undefined): string[] {
  const content = prompt?.messages.at(-1)?.content;
  return Array.isArray(content)
    ? content.flatMap((block) =>
        block["type"] === "tool_result" ? [String(block["content"])] : [],
      )
    : [];
}

export function promptWith(prompts: readonly AgentPrompt[], text: string) {
  return prompts.find((prompt) =>
    messageTexts(prompt).some((each) => each.includes(text)),
  );
}

export function rootPrompts(prompts: readonly AgentPrompt[]) {
  return prompts.filter((prompt) => promptWith([prompt], PERSON_TEXT));
}

export function rootResults(prompts: readonly AgentPrompt[], step: number) {
  return toolResults(rootPrompts(prompts)[step]);
}

export function requestsWith(prompts: readonly AgentPrompt[], text: string) {
  return prompts.filter((prompt) => promptWith([prompt], text)).length;
}

export function resultsIn(prompts: readonly AgentPrompt[], text: string) {
  return prompts
    .filter((prompt) => promptWith([prompt], text))
    .flatMap(toolResults);
}

export async function delegate(
  options: Engine | Parameters<typeof createEngineFixture>[0],
  ...rootSteps: AgentStep[]
) {
  const fixture = await createEngineFixture(
    typeof options === "string" ? { engine: options } : options,
  );
  fixture.model.reply(...rootSteps, "Started.", ...SPARE_STEPS);
  return {
    fixture,
    run: async () => {
      await fixture.mention({ text: PERSON_TEXT, ts: THREAD_TS });
      await fixture.drain();
      return fixture.model.agentPrompts();
    },
  };
}

export const MEMBER_TEXT = "Check the deploys.";

export const releaseQuestion = {
  question: "Ship today?",
  header: "Schedule",
  options: [
    { label: "Ship", description: "Ship now." },
    { label: "Wait", description: "Wait until tomorrow." },
  ],
};

/** Give the Lead one child and route its result back to the Lead. */
export async function leadWithWorker(
  engine: Engine,
  childStep: AgentStep | string,
  ...resultSteps: (AgentStep | string)[]
) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.replyIn(
    "LEAD-CHILD-DONE",
    ...resultSteps,
    "LEAD-FINAL",
    ...SPARE_STEPS,
  );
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
  await fixture.webMessage({
    text: MEMBER_TEXT,
    conversationId: lead.leadId,
  });
  return { fixture, ...lead };
}
