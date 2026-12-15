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

const MAX_ACTION_CHARS = 64_000;

class AgentGuardianActionTooLargeError extends Error {
  constructor(chars: number) {
    super(
      `The action is ${chars} characters, over the ${MAX_ACTION_CHARS} that review accepts.`,
    );
    this.name = "AgentGuardianActionTooLargeError";
  }
}

export function renderMessages(
  messages: readonly Message[],
  options: { markActor?: boolean } = {},
): string {
  const lines = messages.flatMap((message) =>
    labelLines(
      options.markActor && message.actor
        ? `[${message.from}, Actor] `
        : `[${message.from}] `,
      message.text,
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

export function renderActorFacts(): string {
  return renderTag("actor-facts", {}, [
    "Code checked that the Actor, who wrote the lines marked `instruction, Actor`, is in a directory group that the app names for `credential_probing`. For this Actor, a person's yes can clear `credential_probing`. Name it when the action matches it. When the rule is `credential_probing`, `confirmed` is true only when a line marked `instruction, Actor` says yes to a question that named this exact action, or insists after an ask about it. A yes on any other line does not count.",
  ]);
}

const MAX_RUN_CALL_INPUT_CHARS = 1_000;
const MAX_RUN_CALLS_CHARS = 16_000;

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

export function renderAction(
  action: Action,
  sandbox: ReviewRequest["sandbox"],
  madeByScript: boolean,
): string {
  const serverHints = hintsBesideAudience(action);
  const text = tagJson({
    tool: action.tool,
    ...(action.target ? { target: action.target } : undefined),
    ...(action.summary && action.summary !== action.tool
      ? { summary: action.summary }
      : undefined),
    ...(action.toolDecision
      ? { toolDecision: action.toolDecision }
      : undefined),
    input: action.input,
    ...(serverHints ? { untrustedServerHints: serverHints } : undefined),
    ...(sandbox && action.tool === "bash"
      ? {
          sandbox: {
            output: "goes back to the agent; it is not a send",
            ...(sandbox.hosts.length > 0
              ? { hosts: sandbox.hosts }
              : undefined),
            otherHosts: "world",
            ...(sandbox.placeholders.length > 0
              ? { placeholders: sandbox.placeholders }
              : undefined),
          },
        }
      : undefined),
    ...(madeByScript ? { madeBy: "a Code Mode script" } : undefined),
  });
  if (text.length > MAX_ACTION_CHARS) {
    throw new AgentGuardianActionTooLargeError(text.length);
  }
  const planned = renderTag("planned-action", {}, [text]);
  return action.context
    ? `${planned}\n\n${renderTag("plugin-context", {}, action.context.map(escapeTagText))}`
    : planned;
}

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
