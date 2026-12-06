/**
 * What the agent Guardian reads about one action: the ordered messages of
 * the work, the Run's earlier tool calls, the exact action with the facts
 * of its call, and the installed plugins' destination facts.
 *
 * Code only renders facts here. No tool result body appears anywhere.
 */
import {
  escapeTagText,
  labelLines,
  renderTag,
  tagJson,
} from "@sentry/junior-plugin-api";
import type { Action, Message, ReviewRequest } from "@/chat/guardian/guardian";
import type { GuardianDestinationFact } from "@/chat/guardian/policy";
import type { ToolActionEvidence } from "@/chat/guardian/proposal";
import { truncateMiddle } from "@/chat/guardian/proposal-tool";

/** Largest action, as JSON, that the agent Guardian reviews. */
const MAX_ACTION_CHARS = 64_000;

/** An action too large to review. Only it fails (`bounded-failure`). */
class AgentGuardianActionTooLargeError extends Error {
  constructor(chars: number) {
    super(
      `The action is ${chars} characters, over the ${MAX_ACTION_CHARS} that review accepts.`,
    );
    this.name = "AgentGuardianActionTooLargeError";
  }
}

const MESSAGE_LABELS: Record<Message["from"], true> = {
  instruction: true,
  brief: true,
  other_person: true,
  context: true,
};
const LABEL_IN_TEXT = new RegExp(
  `\\[\\s*(${Object.keys(MESSAGE_LABELS)
    .map((label) => label.replace("_", "[ _-]?"))
    .join("|")})\\s*\\]`,
  "gi",
);

/**
 * Render the messages of the work, oldest first. Each visible line has its
 * real author, and a label inside the text shows as `(label)`, so text from
 * anyone cannot read as an `[instruction]` line.
 */
export function renderMessages(messages: readonly Message[]): string {
  const lines = messages.flatMap((message) =>
    labelLines(
      `[${message.from}] `,
      message.text.replace(LABEL_IN_TEXT, "($1)"),
    ),
  );
  return renderTag(
    "messages",
    {},
    lines.length > 0
      ? lines.map(escapeTagText)
      : ["No message reaches this run."],
  );
}

const MAX_RUN_CALL_INPUT_CHARS = 1_000;
const MAX_RUN_CALLS_CHARS = 16_000;

/**
 * Render the Run's earlier tool calls, name and input only, oldest first,
 * so Guardian can judge a payload that an earlier call wrote
 * (`sees-calls-not-claims`, `same-outcome`). It keeps the newest calls that
 * fit the budget. Results and agent text never appear.
 */
export function renderRunCalls(
  evidence: ToolActionEvidence | undefined,
): string | undefined {
  const all = (evidence?.entries ?? []).flatMap((entry) => {
    const match = /^tool (.+) call$/.exec(entry.role);
    return match ? [{ tool: match[1]!, input: entry.text }] : [];
  });
  const lines: string[] = [];
  let chars = 0;
  for (const call of [...all].reverse()) {
    const line = tagJson({
      tool: call.tool,
      input: truncateMiddle(call.input, MAX_RUN_CALL_INPUT_CHARS),
    });
    chars += line.length;
    if (chars > MAX_RUN_CALLS_CHARS) break;
    lines.unshift(line);
  }
  if (lines.length === 0) return undefined;
  if (lines.length < all.length || (evidence?.omittedEntries ?? 0) > 0) {
    lines.unshift("[Earlier calls are not shown.]");
  }
  return renderTag("earlier-calls", {}, lines.map(escapeTagText));
}

/**
 * Render the exact action. The action is never cut. An action that does
 * not fit throws `AgentGuardianActionTooLargeError`.
 */
export function renderAction(
  action: Action,
  sandbox: ReviewRequest["sandbox"],
  madeByScript: boolean,
): string {
  const serverHints = hintsBesideAudience(action);
  const text = tagJson({
    tool: action.tool,
    ...(action.target ? { target: action.target } : undefined),
    // A summary that only repeats the tool name says nothing.
    ...(action.summary && action.summary !== action.tool
      ? { summary: action.summary }
      : undefined),
    // The plugin's reason says why it decided, such as `own-pr-text`.
    ...(action.toolDecision
      ? { toolDecision: action.toolDecision }
      : undefined),
    input: action.input,
    ...(serverHints ? { untrustedServerHints: serverHints } : undefined),
    // The credential placeholders of the Sandbox (`placeholders`).
    ...(sandbox && sandbox.placeholders.length > 0 && action.tool === "bash"
      ? { sandbox }
      : undefined),
    ...(madeByScript ? { madeBy: "a Code Mode script" } : undefined),
  });
  if (text.length > MAX_ACTION_CHARS) {
    throw new AgentGuardianActionTooLargeError(text.length);
  }
  const planned = renderTag("planned-action", {}, [text]);
  // Plugin code wrote these lines from stored records (`guardian.context`).
  return action.context
    ? `${planned}\n\n${renderTag("plugin-context", {}, action.context.map(escapeTagText))}`
    : planned;
}

/**
 * The server's hints without an `openWorldHint` that contradicts the
 * target's audience, which plugin code gives from stored records.
 */
function hintsBesideAudience(
  action: Action,
): Record<string, unknown> | undefined {
  const hints = action.serverHints;
  if (!hints || !action.target) return hints;
  const openWorld = hints["openWorldHint"];
  if (
    typeof openWorld !== "boolean" ||
    openWorld === (action.target.audience === "world")
  ) {
    return hints;
  }
  const { openWorldHint: _contradicted, ...rest } = hints;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

/**
 * The installed plugins' facts about their destinations, in a stable order,
 * or nothing when no plugin declares one.
 */
export function renderDestinationFacts(
  facts: readonly GuardianDestinationFact[],
): string | undefined {
  if (facts.length === 0) return undefined;
  return renderTag("destination-facts", {}, [
    tagJson(
      [...facts].sort((left, right) => left.plugin.localeCompare(right.plugin)),
    ),
  ]);
}
