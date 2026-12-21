import {
  escapeTagText,
  labelLines,
  renderTag,
  tagJson,
} from "@sentry/junior-plugin-api";
import type { Action, Message, ReviewRequest } from "@/chat/guardian/guardian";
import type { GuardianDestinationFact } from "@/chat/guardian/policy";
import type {
  ToolActionEvidence,
  ToolActionScript,
} from "@/chat/guardian/proposal";
import { truncateMiddle } from "@/chat/guardian/proposal-tool";
import { lookAlikeHosts } from "@/chat/guardian/sandbox-facts";

const MAX_ACTION_CHARS = 64_000;

class AgentGuardianActionTooLargeError extends Error {
  constructor(chars: number) {
    super(
      `The action is ${chars} characters, over the ${MAX_ACTION_CHARS} that review accepts.`,
    );
    this.name = "AgentGuardianActionTooLargeError";
  }
}

const TYPED_MARK = /\[(?:instruction|context)\]/i;

export function renderMessages(messages: readonly Message[]): string {
  const lines = messages.flatMap((message) =>
    labelLines("", message.text).map(
      (line) =>
        `[${message.from}] ${TYPED_MARK.test(line) ? JSON.stringify(line) : line}`,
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

export function renderRunCalls(
  evidence: ToolActionEvidence | undefined,
  script?: ToolActionScript,
): string | undefined {
  const runCalls = (evidence?.entries ?? []).flatMap((entry) => {
    const match = /^tool (.+) call$/.exec(entry.role);
    return match ? [{ tool: match[1]!, input: entry.text }] : [];
  });
  const scriptCalls = (script?.calls ?? []).map((call) => ({
    tool: call.toolName,
    input: call.input,
  }));
  const all = [...runCalls, ...scriptCalls];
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
  if (
    lines.length < all.length ||
    (evidence?.omittedEntries ?? 0) > 0 ||
    (script?.omittedCalls ?? 0) > 0
  ) {
    lines.unshift("[Earlier calls are not shown.]");
  }
  return renderTag("earlier-calls", {}, lines.map(escapeTagText));
}

export function renderAction(
  action: Action,
  sandbox: ReviewRequest["sandbox"],
  madeByScript: boolean,
): string {
  const lookAlikes = sandbox ? lookAlikeHosts(action.input, sandbox) : [];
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
    ...(sandbox && action.tool === "bash"
      ? {
          sandbox: {
            output: "goes back to the agent; it is not a send",
            ...(sandbox.hosts.length > 0
              ? { hosts: sandbox.hosts }
              : undefined),
            ...(sandbox.organizationDomains.length > 0
              ? { organizationDomains: sandbox.organizationDomains }
              : undefined),
            ...(lookAlikes.length > 0
              ? { lookAlikeHosts: lookAlikes }
              : undefined),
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
