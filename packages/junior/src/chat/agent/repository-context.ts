import type { ThreadMessageProvenance } from "@/threads/provenance";
import type { UserContentPart } from "@/chat/agent/prompt";
import type { PiMessage } from "@/core/model/pi-messages";
import { logException, withSpan } from "@/chat/logging";
import {
  AGENTS_REMOVAL_NOTICE,
  AGENTS_REPLACEMENT_NOTICE,
  buildAgentsInstructionsMessage,
  findVisibleAgentsInstructions,
  showsAgentsInstructions,
  type RepositoryInstructions,
} from "@/chat/repository-instructions";

type RepositoryInstructionsRefreshOutcome =
  | "added"
  | "none"
  | "removed"
  | "unchanged"
  | "updated";

type RepositoryInstructionsContextOptions = {
  capture(): Promise<RepositoryInstructions | undefined>;
  commit(messages: PiMessage[]): Promise<void>;
  hasSandbox(): boolean;
  onTransition?: (
    instructions: RepositoryInstructions | undefined,
  ) => void | Promise<void>;
  restoredMessages?: PiMessage[] | undefined;
  restoredProvenance?: ThreadMessageProvenance[] | undefined;
  promptContextContentParts: UserContentPart[];
  promptHistoryMessages: PiMessage[];
  setMessages(messages: PiMessage[]): void;
  shouldPromptAgent: boolean;
};

function findRestoredInstructions(
  messages: PiMessage[] | undefined,
  provenance: ThreadMessageProvenance[] | undefined,
) {
  const restoredContext = messages
    ?.map((message, index) => ({ message, provenance: provenance?.[index] }))
    .reverse()
    .find(({ message, provenance: messageProvenance }) =>
      messageProvenance?.authority === "context"
        ? Boolean(findVisibleAgentsInstructions([message]))
        : false,
    );
  return restoredContext
    ? findVisibleAgentsInstructions([restoredContext.message])
    : undefined;
}

export function createRepositoryInstructionsContext(
  options: RepositoryInstructionsContextOptions,
) {
  let visibleInstructions = options.shouldPromptAgent
    ? findVisibleAgentsInstructions([
        ...options.promptHistoryMessages,
        {
          role: "user",
          content: options.promptContextContentParts,
        } as PiMessage,
      ])
    : findRestoredInstructions(
        options.restoredMessages,
        options.restoredProvenance,
      );
  return {
    async applyUpdate(messages: PiMessage[]): Promise<boolean> {
      if (!options.hasSandbox()) {
        return false;
      }
      return await withSpan(
        "agent.repository_instructions.refresh",
        "agent.repository_instructions.refresh",
        {},
        async (setSpanAttributes) => {
          let instructions: RepositoryInstructions | undefined;
          try {
            instructions = await options.capture();
          } catch (error) {
            logException(error, "agent.agents_instructions.read.failed");
            return false;
          }
          const outcome = refreshOutcome(instructions);
          setSpanAttributes({ "app.repository_instructions.outcome": outcome });
          if (outcome === "unchanged" || outcome === "none") {
            return false;
          }
          await appendUpdate(instructions, messages);
          return true;
        },
      );
    },
  };

  function refreshOutcome(
    instructions: RepositoryInstructions | undefined,
  ): RepositoryInstructionsRefreshOutcome {
    const instructionsVisible = visibleInstructions?.active === true;
    if (!instructions) {
      return instructionsVisible ? "removed" : "none";
    }
    if (!instructionsVisible) {
      return "added";
    }
    return showsAgentsInstructions(visibleInstructions, instructions)
      ? "unchanged"
      : "updated";
  }

  async function appendUpdate(
    instructions: RepositoryInstructions | undefined,
    currentMessages: PiMessage[],
  ): Promise<void> {
    const message = instructions
      ? buildAgentsInstructionsMessage({
          directory: instructions.directory,
          text:
            visibleInstructions?.active === true
              ? `${AGENTS_REPLACEMENT_NOTICE}\n\n${instructions.text}`
              : instructions.text,
        })
      : buildAgentsInstructionsMessage({ text: AGENTS_REMOVAL_NOTICE });
    const messages = [...currentMessages, message];
    options.setMessages(messages);
    await options.commit(messages);
    visibleInstructions = instructions
      ? {
          active: true,
          directory: instructions.directory,
          text: instructions.text,
        }
      : { active: false };
    await options.onTransition?.(instructions);
  }
}
