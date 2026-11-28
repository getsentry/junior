/**
 * What the agent Guardian reads about one action: the ordered messages of
 * the work, the exact action with the facts of its call, and the read-only
 * provenance lookup of the second tier.
 *
 * Code only renders facts here. No tool result body appears anywhere:
 * `readProvenance` says only where a value came from.
 */
import {
  escapeTagText,
  labelLines,
  renderTag,
  tagJson,
} from "@sentry/junior-plugin-api";
import type { Action, Message, ReviewRequest } from "@/chat/guardian/guardian";
import type { ToolActionProposal } from "@/chat/guardian/proposal";

/** Largest action, as JSON, that the agent Guardian reviews. */
const MAX_ACTION_CHARS = 64_000;

/** Most tool calls that one provenance lookup lists. */
const MAX_PROVENANCE_CALLS = 20;

/** An action too large to review. Only it fails (`bounded-failure`). */
class AgentGuardianActionTooLargeError extends Error {
  constructor(chars: number) {
    super(
      `The action is ${chars} characters, over the ${MAX_ACTION_CHARS} that review accepts.`,
    );
    this.name = "AgentGuardianActionTooLargeError";
  }
}

/**
 * Render the messages of the work, oldest first. Each visible line has its
 * real author, so text from anyone cannot start an `[instruction]` line.
 */
export function renderMessages(messages: readonly Message[]): string {
  const lines = messages.flatMap((message) =>
    labelLines(`[${message.from}] `, message.text),
  );
  return renderTag(
    "messages",
    {},
    lines.length > 0
      ? lines.map(escapeTagText)
      : ["No message reaches this run."],
  );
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
 * `readProvenance`: where an exact `ref`, such as a file path, an id, or a
 * value, appears in this run: in an `instruction` message, in the input of
 * earlier tool and Code Mode script calls, or in tool results, each with
 * the input of the call that returned it. It never returns the body of a
 * tool result.
 */
export function readProvenance(
  messages: readonly Message[],
  proposal: ToolActionProposal | undefined,
  ref: string,
): string {
  const calls: Array<{ input: string; tool: string }> = [];
  const resultsFrom: Array<{ call?: string; tool: string }> = [];
  // The latest call of each tool, so a result names the call that made it.
  const lastCall = new Map<string, string>();
  for (const entry of proposal?.evidence?.entries ?? []) {
    const tool = /^tool (.+) (call|result)$/.exec(entry.role);
    if (tool?.[2] === "call") {
      lastCall.set(tool[1]!, entry.text);
    }
    if (!entry.text.includes(ref)) {
      continue;
    }
    if (tool?.[2] === "call") {
      calls.push({ tool: tool[1]!, input: entry.text });
    } else if (tool) {
      const call = lastCall.get(tool[1]!);
      resultsFrom.push({ tool: tool[1]!, ...(call ? { call } : undefined) });
    }
  }
  return renderTag("untrusted-data", {}, [
    tagJson({
      ref,
      inMessages: [
        ...new Set(
          messages
            .filter((message) => message.text.includes(ref))
            .map((message) => message.from),
        ),
      ],
      toolCalls: calls.slice(-MAX_PROVENANCE_CALLS),
      ...(proposal?.script
        ? {
            scriptCalls: proposal.script.calls
              .filter((call) => call.input.includes(ref))
              .slice(-MAX_PROVENANCE_CALLS),
          }
        : undefined),
      toolResultsFrom: resultsFrom,
    }),
  ]);
}
