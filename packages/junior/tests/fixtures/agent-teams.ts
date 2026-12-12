// Steps of a root that starts child agents, and readers of the model
// requests that they cause, shared by the agent-teams parity files. Each
// child's task text routes its model requests, since children run beside
// their parent in any order.
import { messageTexts, type AgentPrompt, type AgentStep } from "./ai-gateway";
import { createEngineFixture, type Engine } from "./engine";

export const THREAD_TS = "1712345.000100";
export const PERSON_TEXT = "delegate the checks";

/** A startAgent tool call. */
export const startAgent = (args: Record<string, unknown>) => ({
  name: "startAgent",
  arguments: args,
});

/** A messageAgent tool call. */
export const messageAgent = (to: string, text: string) => ({
  name: "messageAgent",
  arguments: { to, text },
});

/** A listAgents call through executeTool. */
export const listAgents = {
  name: "executeTool",
  arguments: { tool_name: "listAgents", arguments: {} },
};

/** A deferred tool call, whose arguments read the request. */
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

/** The child that the request's first tool result names. */
export const resultChild = (prompt: AgentPrompt) => ({
  conversation_id: JSON.parse(toolResults(prompt)[0]!).conversation_id,
});

/** Tool calls in one model step, with no text. */
export const calls = (
  ...toolCalls: AgentStep["toolCalls"] & {}
): AgentStep => ({
  text: "",
  toolCalls,
});

/**
 * One model step that calls each tool with no arguments: the `direct` ones
 * by name and the `deferred` ones through executeTool.
 */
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

/** The tools that a prompt's last tool results refuse, with each reason. */
export function disabledResults(prompt: AgentPrompt | undefined) {
  return Object.fromEntries(
    toolResults(prompt).flatMap((text) => {
      const match = DISABLED_RESULT.exec(text);
      return match ? [[match[1]!, match[2]!]] : [];
    }),
  );
}

// Main also runs a Turn for each child's result, which has the steps left.
export const SPARE_STEPS = ["Noted.", "Noted.", "Noted."];

/** The text of each tool result in a prompt's last message, in call order. */
export function toolResults(prompt: AgentPrompt | undefined): string[] {
  const content = prompt?.messages.at(-1)?.content;
  return Array.isArray(content)
    ? content.flatMap((block) =>
        block["type"] === "tool_result" ? [String(block["content"])] : [],
      )
    : [];
}

/** The prompt of the first request whose messages contain `text`. */
export function promptWith(prompts: readonly AgentPrompt[], text: string) {
  return prompts.find((prompt) =>
    messageTexts(prompt).some((each) => each.includes(text)),
  );
}

/** The root's model requests, oldest first. */
export function rootPrompts(prompts: readonly AgentPrompt[]) {
  return prompts.filter((prompt) => promptWith([prompt], PERSON_TEXT));
}

/** The tool results of the root's model request `step`, from 0. */
export function rootResults(prompts: readonly AgentPrompt[], step: number) {
  return toolResults(rootPrompts(prompts)[step]);
}

/** How many requests have messages that contain `text`. */
export function requestsWith(prompts: readonly AgentPrompt[], text: string) {
  return prompts.filter((prompt) => promptWith([prompt], text)).length;
}

/** The tool results of the requests whose messages contain `text`. */
export function resultsIn(prompts: readonly AgentPrompt[], text: string) {
  return prompts
    .filter((prompt) => promptWith([prompt], text))
    .flatMap(toolResults);
}

/**
 * A fixture whose root starts the given steps when a person mentions it, and
 * `run`, which sends the mention and returns every model request.
 */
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
