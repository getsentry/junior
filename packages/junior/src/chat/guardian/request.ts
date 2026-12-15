import { instructionAuthor } from "@/threads/kind-behavior";
import { readTopLevelAgentMessages } from "@/chat/input-tags";
import type { Message } from "@/chat/guardian/guardian";
import type { ToolActionProposal } from "@/chat/guardian/proposal";

export function currentAuthor(
  context: ToolActionProposal["context"],
): "person" | "automation" | "brief" | "event" {
  const author = instructionAuthor(context.source);
  return author === "person" && context.actor.platform === "system"
    ? "event"
    : author;
}

function isPerson(message: { author: string }): boolean {
  return message.author === "user" || message.author === "other person";
}

type TurnWatch = NonNullable<ToolActionProposal["context"]["watch"]>;
type EventFacts = TurnWatch["events"][number];

function authorFrom(task: EventFacts): Message["from"] {
  const author = task.authorText;
  return author?.verified && author.authorId ? "instruction" : "context";
}

function watchMessages(watch: TurnWatch): Message[] {
  const plugin = watch.creator.plugin
    ? ` (${watch.creator.plugin} plugin)`
    : "";
  const intents = new Set<string>();
  const messages: Message[] = [];
  for (const task of watch.events) {
    if (!intents.has(task.instructions)) {
      intents.add(task.instructions);
      messages.push({
        from: "instruction",
        text: `Watch intent${plugin}: ${task.instructions}`,
      });
    }
    const about = [task.about, task.trustedSummary].filter(Boolean);
    if (about.length > 0) {
      messages.push({ from: "context", text: `Event: ${about.join(": ")}` });
    }
    if (task.authorText) {
      messages.push({
        from: authorFrom(task),
        text: task.authorText.text,
      });
    }
    if (task.externalText) {
      messages.push({ from: "context", text: task.externalText });
    }
  }
  return messages;
}

export function guardianMessages(proposal: ToolActionProposal): Message[] {
  const { context, rootConversation } = proposal;
  const author = currentAuthor(context);
  const messages: Message[] = [];
  if (author === "automation") {
    messages.push({ from: "instruction", text: context.userIntent });
  }
  if (context.lead) {
    messages.push({ from: "context", text: "[This Run is a Space's Lead.]" });
  }
  if (rootConversation?.truncated) {
    messages.push({ from: "context", text: "[Older messages are not shown.]" });
  }
  const root = rootConversation?.messages ?? [];
  const shown = root.some(
    (message) =>
      message.author === "user" && message.text === context.userIntent,
  );
  const personLineFollows =
    !context.watch && author === "person" && !shown && !!context.userIntent;
  const rootBriefs = context.source.kind === "parent_message";
  for (const [index, message] of root.entries()) {
    const next = root[index + 1];
    const answered = next ? isPerson(next) : personLineFollows;
    if (message.author === "assistant" && !answered) continue;
    messages.push({
      from: isPerson(message) ? "instruction" : "context",
      text: message.text,
      ...(author === "person" && message.author === "user"
        ? { actor: true as const }
        : undefined),
      ...(rootBriefs && message.author === "user"
        ? { brief: true as const }
        : undefined),
    });
  }
  if (context.watch) {
    messages.push(...watchMessages(context.watch));
    return messages;
  }
  const briefs =
    author === "brief"
      ? readTopLevelAgentMessages(context.userIntent)
      : undefined;
  if (briefs) {
    for (const brief of briefs) {
      messages.push(
        {
          from: "context",
          text: `[The agent of Thread ${brief.conversationId ?? "unknown"} sent this brief:]`,
        },
        { from: "instruction", text: brief.text, brief: true },
      );
    }
  } else if (!shown && author !== "automation" && context.userIntent) {
    messages.push({
      from: author === "event" ? "context" : "instruction",
      text: context.userIntent,
      ...(author === "person" ? { actor: true as const } : undefined),
      ...(author === "brief" ? { brief: true as const } : undefined),
    });
  }
  return messages;
}
