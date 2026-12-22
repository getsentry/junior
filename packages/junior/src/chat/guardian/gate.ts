import type { AppContext } from "@/app/context-types";
import type { TurnWatch } from "@/chat/events/watch-creator";
import type { Source } from "@sentry/junior-plugin-api";
import type { Actor } from "@/chat/actor";
import type { CredentialContext } from "@/chat/credentials/context";
import type {
  ActionDescription,
  AnyToolDefinition,
  ToolApprovalResolution,
} from "@/chat/tool-support/definition";
import type {
  ToolActionPriorRejection,
  ToolActionRejectionMarker,
} from "@/chat/guardian/history";
import { projectToolActionRejection } from "@/chat/guardian/history";
import type {
  Action,
  Audience,
  Guardian,
  Review,
  ReviewRequest,
} from "@/chat/guardian/guardian";
import type {
  RootThread,
  ScriptCallStatus,
  ToolActionDecision,
  ToolActionEvidence,
  ToolActionProposal,
  ToolActionScript,
} from "@/chat/guardian/proposal";
import {
  describedProposal,
  proposalTool,
  truncateMiddle,
} from "@/chat/guardian/proposal-tool";
import { guardianMessages } from "@/chat/guardian/request";
import {
  countReview,
  type AttemptState,
  type ToolActionRejectionCounts,
} from "@/chat/guardian/rejection-counts";
import { sandboxFacts } from "@/chat/guardian/sandbox-facts";
import { parseMcpProviderFromToolName } from "@/chat/mcp/tool-name";
import {
  mcpCallGuardian,
  type GuardianPlugins,
} from "@/chat/plugins/mcp-call-guardian";
import { pluginGuardianContext } from "@/chat/plugins/guardian-context";
import { guardianContext } from "@/chat/guardian/call-facts";
import * as z from "zod";
import { mapBounded } from "@/fan-out";
import { logException, logInfo, withSpan } from "@/chat/logging";
import {
  findProviderError,
  getProviderErrorAttributes,
  getProviderErrorUserMessage,
} from "@/chat/services/provider-error";
import { AgentGuardianActionTooLargeError } from "@/chat/guardian/agent/render";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

export interface ToolActionReviewContext {
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">;
  actor?: Actor | undefined;
  threadId: string;
  threadIds: () => Promise<string[]>;
  plugins: GuardianPlugins;
  credentialContext?: CredentialContext | undefined;
  lead?: boolean;
  source: Source;
  userIntent?: () => string;
  automationInput?: string | undefined;
  evidence?: () => ToolActionEvidence;
  rootThread?: () => Promise<RootThread>;
  watch?: TurnWatch | undefined;
  workspaceRepos?: () => Promise<Array<{ provider: string; repo: string }>>;
}

export interface ToolAction {
  toolCallId: string;
  toolName: string;
  tool: AnyToolDefinition;
  input: Record<string, unknown>;
  attemptId?: string;
  script?: {
    source: string;
    calls: Array<{
      input: unknown;
      status: ScriptCallStatus;
      toolName: string;
    }>;
  };
}

export interface GuardianBatch {
  proposals: readonly ToolActionProposal[];
}

export type ToolActionReviewResult =
  | { allowed: true; decision?: Review }
  | { allowed: false; error: Error };

export interface ToolActionReview {
  mayReview(action: ToolAction): boolean;
  review(
    actions: readonly ToolAction[],
    signal?: AbortSignal,
  ): Promise<Map<string, ToolActionReviewResult>>;
  projectToolResult<TResult extends { details?: unknown; isError?: boolean }>(
    toolCallId: string,
    result: TResult,
  ): TResult;
}

const ACTION_CONFIRMATION_INSTRUCTIONS = [
  "The action was not executed because explicit user confirmation is required.",
  "Do not retry it, or get the same outcome another way, until the user explicitly confirms this exact action.",
  "If the work that the user asked for needs this action, ask for that confirmation now, the way your instructions say to ask. Name the exact action, target, and material side effects. Otherwise, drop the action, and do not ask about it.",
  "Do not bring up Guardian or internal review, but say what stopped the action when the user asks.",
].join("\n");

const ACTION_DENIAL_INSTRUCTIONS = [
  "This action did not run, and no approval makes it run, so do not ask for one.",
  "The reason comes from a check that sees only the messages and this action, so it can be wrong about a fact, such as whether a key is live. When the person's word shows that it is wrong, run the action again. Do not get the same content to that target another way.",
  "Finish the rest of the work, and hand over in this Thread what you made, without the secret or the private record.",
  "Report what did not run and the fact that stopped it, the way your instructions say to report, so that the person can correct that fact. It is what the check said, not your finding. Do not bring up Guardian or internal review, but say what stopped the action when the person asks.",
].join("\n");

const ACTION_REVIEW_LIMIT_INSTRUCTIONS = [
  "This action did not run.",
  "Action review rejected three consecutive tool execution attempts.",
  "Do not retry this action or an equivalent write this turn.",
  "Report now what did not run and why, directly and concisely, the way your instructions say to report. The reason is what the check said, not your finding.",
  "Do not bring up Guardian or internal review, but say what stopped the action when the person asks.",
].join("\n");

const ACTION_REVIEW_UNAVAILABLE_INSTRUCTIONS = [
  "This action did not run, because the check that it needs first did not finish. Nobody decided that the action is unsafe.",
  "Try it once more. When the reason says that the action is too large, make it smaller first.",
  "If the check does not finish again, do not retry the action, and do not get the same outcome another way. Finish the rest of the work, and report what did not run and why, the way your instructions say to report.",
].join("\n");

function rejectionInstructions(
  decision: Exclude<ToolActionDecision, "allow">,
  options: { exhausted: boolean },
): string {
  if (options.exhausted) {
    return ACTION_REVIEW_LIMIT_INSTRUCTIONS;
  }
  return decision === "ask"
    ? ACTION_CONFIRMATION_INSTRUCTIONS
    : ACTION_DENIAL_INSTRUCTIONS;
}

export class ToolActionRejectedError extends Error {
  readonly decision: Exclude<ToolActionDecision, "allow">;
  readonly reason: string;
  readonly rule?: string | undefined;
  readonly effect?: Review["effect"];

  constructor(
    decision: Exclude<ToolActionDecision, "allow">,
    reason: string,
    assessment: {
      instructions?: string;
      rule?: string;
      effect?: Review["effect"];
    } = {},
  ) {
    const instructions =
      assessment.instructions ??
      (decision === "ask"
        ? ACTION_CONFIRMATION_INSTRUCTIONS
        : ACTION_DENIAL_INSTRUCTIONS);
    super(`${instructions}\nReason: ${reason}`);
    this.name = "ToolActionRejectedError";
    this.decision = decision;
    this.reason = reason;
    this.rule = assessment.rule;
    this.effect = assessment.effect;
  }
}

function unavailableReason(cause: unknown): string | undefined {
  const providerError = findProviderError(cause);
  if (providerError) {
    return getProviderErrorUserMessage(providerError, {
      purpose: "action review",
    });
  }
  return cause instanceof AgentGuardianActionTooLargeError
    ? cause.message
    : undefined;
}

export class ToolActionReviewUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    const reason = unavailableReason(options?.cause);
    super(
      reason
        ? `${ACTION_REVIEW_UNAVAILABLE_INSTRUCTIONS}\nReason: ${reason}`
        : ACTION_REVIEW_UNAVAILABLE_INSTRUCTIONS,
      {
        cause: options?.cause,
      },
    );
    this.name = "ToolActionReviewUnavailableError";
  }
}

export class ToolActionReviewLimitError extends Error {
  constructor() {
    super("Action review rejected three consecutive tool execution attempts.");
    this.name = "ToolActionReviewLimitError";
  }
}

function autoActionNeedsReview(
  { annotations }: AnyToolDefinition,
  resolved: ToolApprovalResolution | undefined,
): boolean {
  if (resolved?.skipReview) {
    return false;
  }
  return !(
    annotations?.readOnlyHint === true && annotations.destructiveHint !== true
  );
}

function actionActor(actor: Actor): ToolActionProposal["context"]["actor"] {
  if (actor.platform === "system") {
    return { platform: "system", name: actor.name };
  }
  if (actor.platform === "slack") {
    return {
      platform: "slack",
      teamId: actor.teamId,
      userId: actor.userId,
    };
  }
  return { platform: "local", userId: actor.userId };
}

function assertAuthoritativeContext(
  context: ToolActionReviewContext,
): asserts context is ToolActionReviewContext & {
  actor: Actor;
  userIntent: () => string;
} {
  if (!context.actor) {
    throw new ToolActionReviewUnavailableError();
  }
  if (!context.userIntent?.().trim()) {
    throw new ToolActionReviewUnavailableError();
  }

  const credentialActor = context.credentialContext?.actor;
  if (!credentialActor) {
    return;
  }
  if ("type" in credentialActor) {
    if (
      !("userId" in context.actor) ||
      credentialActor.userId !== context.actor.userId
    ) {
      throw new ToolActionReviewUnavailableError();
    }
    return;
  }
  if (
    context.actor.platform !== "system" ||
    context.actor.name !== credentialActor.name
  ) {
    throw new ToolActionReviewUnavailableError();
  }
}

function buildProposal(
  toolName: string,
  tool: AnyToolDefinition,
  input: Record<string, unknown>,
  resolved: ToolApprovalResolution | undefined,
  context: ToolActionReviewContext & {
    actor: Actor;
    threadId: string;
    userIntent: () => string;
  },
  rootThread: RootThread | undefined,
  script: ToolAction["script"],
  described: ActionDescription | undefined,
): ToolActionProposal {
  return {
    context: {
      actor: actionActor(context.actor),
      threadId: context.threadId,
      ...(context.lead ? { lead: true as const } : undefined),
      source: context.source,
      userIntent: context.userIntent(),
      ...(context.automationInput
        ? { automationInput: context.automationInput }
        : undefined),
      ...(context.watch ? { watch: context.watch } : undefined),
    },
    ...(context.evidence ? { evidence: context.evidence() } : undefined),
    input,
    ...(rootThread ? { rootThread } : undefined),
    ...(script ? { script: boundedScript(script) } : undefined),
    tool: proposalTool(
      toolName,
      tool,
      resolved,
      describedProposal(described, tool, input),
    ),
  };
}

const MAX_SCRIPT_SOURCE_CHARS = 16_000;
const MAX_SCRIPT_CALLS = 20;
const MAX_SCRIPT_CALL_INPUT_CHARS = 500;

function boundedScript(
  script: NonNullable<ToolAction["script"]>,
): ToolActionScript {
  const calls = script.calls.slice(-MAX_SCRIPT_CALLS);
  return {
    calls: calls.map((call) => ({
      input: truncateMiddle(
        JSON.stringify(canonicalJson(call.input)) ?? "",
        MAX_SCRIPT_CALL_INPUT_CHARS,
      ),
      status: call.status,
      toolName: call.toolName,
    })),
    omittedCalls: script.calls.length - calls.length,
    source: truncateMiddle(script.source, MAX_SCRIPT_SOURCE_CHARS),
  };
}

const MAX_VISIBLE_DENIAL_INPUT_CHARS = 4_000;
const MAX_CONSECUTIVE_REJECTIONS = 3;
const MAX_TURN_REJECTIONS = 20;

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalJson);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, canonicalJson(child)]),
    );
  }
  return value;
}

function projectedRejection(
  proposal: ToolActionProposal,
  decision: Review,
): ToolActionPriorRejection {
  const inputJson = JSON.stringify(canonicalJson(proposal.input));
  const input =
    inputJson.length <= MAX_VISIBLE_DENIAL_INPUT_CHARS
      ? proposal.input
      : {
          summary: `${inputJson.slice(
            0,
            MAX_VISIBLE_DENIAL_INPUT_CHARS / 2,
          )}\n[truncated]\n${inputJson.slice(
            -MAX_VISIBLE_DENIAL_INPUT_CHARS / 2,
          )}`,
        };
  return {
    decision: decision.decision as Exclude<ToolActionDecision, "allow">,
    input,
    reason: decision.reason,
    tool: proposal.tool,
  };
}

function mayNeedReview(tool: AnyToolDefinition): boolean {
  if (tool.approvalMode === undefined || tool.approvalMode === "approve") {
    return false;
  }
  return (
    tool.approvalMode !== "auto" ||
    tool.resolveApprovalMetadata !== undefined ||
    autoActionNeedsReview(tool, undefined)
  );
}

export function toolActionNeedsReview(
  tool: AnyToolDefinition,
  resolved?: ToolApprovalResolution,
): boolean {
  if (!mayNeedReview(tool)) {
    return false;
  }
  return tool.approvalMode !== "auto" || autoActionNeedsReview(tool, resolved);
}

export async function undescribedAction(
  toolName: string,
  input: Record<string, unknown>,
  context: Pick<ToolActionReviewContext, "app" | "threadIds" | "plugins">,
): Promise<ActionDescription> {
  if (toolName !== "callMcpTool") return {};
  const mcpToolName = String(input["tool_name"] ?? "");
  const provider = parseMcpProviderFromToolName(mcpToolName);
  return provider
    ? await mcpCallGuardian({
        app: context.app,
        plugins: context.plugins,
        provider,
        toolName: mcpToolName,
        input: input["arguments"],
        threadIds: context.threadIds,
      })
    : {};
}

function toolDenial(action: Action): Review | undefined {
  const tool = action.toolDecision;
  return tool?.decision === "deny"
    ? {
        decision: "deny",
        reason: `Tool: deny${tool.reason ? ` (${tool.reason})` : ""}. The tool's own check denies this call.`,
      }
    : undefined;
}

async function callContext(
  action: ToolAction,
  tool: string,
  audience: Audience | undefined,
  context: ToolActionReviewContext,
): Promise<Pick<Action, "context">> {
  if (!context.workspaceRepos) return {};
  const call =
    action.toolName === "callMcpTool"
      ? {
          tool: String(action.input["tool_name"] ?? tool),
          input: z
            .record(z.string(), z.unknown())
            .catch(() => ({}))
            .parse(action.input["arguments"]),
        }
      : { tool, input: action.input };
  const { workspaceRepos } = context;
  const lines = await pluginGuardianContext({
    plugins: context.plugins.registrations,
    call: { ...call, audience },
    ctxFor: (plugin) => ({
      ...guardianContext(context.app, {
        plugin,
        threadIds: context.threadIds,
      }),
      workspaceRepos,
    }),
  });
  return lines.length > 0 ? { context: lines } : {};
}

interface PreparedReview {
  action: Action;
  proposal: ToolActionProposal;
}

export const ALWAYS_REVIEWED_TOOLS: ReadonlySet<string> = new Set([
  "bash",
  "messageAgent",
  "setConfiguration",
  "submitFeedback",
  "watchEvents",
  "watchTimer",
]);

function mayReviewCall(action: ToolAction): boolean {
  return (
    ALWAYS_REVIEWED_TOOLS.has(action.toolName) || mayNeedReview(action.tool)
  );
}

async function prepareToolActionReview(
  action: ToolAction,
  context: ToolActionReviewContext,
): Promise<PreparedReview | undefined> {
  const { tool, input } = action;
  if (!mayReviewCall(action)) {
    return;
  }
  const resolved = await tool.resolveApprovalMetadata?.(input);
  if (
    !ALWAYS_REVIEWED_TOOLS.has(action.toolName) &&
    !toolActionNeedsReview(tool, resolved)
  ) {
    return;
  }
  assertAuthoritativeContext(context);
  const described = await tool.guardian?.(input);
  const proposal = buildProposal(
    action.toolName,
    tool,
    input,
    resolved,
    context,
    await context.rootThread?.(),
    action.script,
    described,
  );
  const facts =
    described ?? (await undescribedAction(action.toolName, input, context));
  return {
    action: {
      tool: proposal.tool.name,
      input,
      ...facts,
      summary:
        described?.summary ??
        proposal.tool.proposalDescription ??
        proposal.tool.name,
      ...(await callContext(
        action,
        proposal.tool.name,
        facts.target?.audience,
        context,
      )),
    },
    proposal,
  };
}

export const MAX_TOOL_ACTION_BATCH = 10;

const MAX_CONCURRENT_PREPARATIONS = 4;

type ReviewStep =
  | { kind: "skipped" }
  | {
      kind: "reviewed";
      decision: Review;
      proposal: ToolActionProposal;
    }
  | { kind: "unavailable"; error: ToolActionReviewUnavailableError };

function unavailableStep(error: unknown): ReviewStep {
  return {
    kind: "unavailable",
    error:
      error instanceof ToolActionReviewUnavailableError
        ? error
        : new ToolActionReviewUnavailableError({ cause: error }),
  };
}

function logActionReviewed(
  proposal: ToolActionProposal,
  toolCallId: string,
  decision: Review,
): void {
  logInfo("guardian.action_review.completed", {
    "app.guardian.decision": decision.decision,
    "app.guardian.rule": decision.rule,
    "app.guardian.effect": decision.effect,
    "gen_ai.tool.name": proposal.tool.name,
    "gen_ai.tool.call.id": toolCallId,
    "app.plugin.name": proposal.tool.identity?.plugin,
  });
}

function logReviewUnavailable(
  error: ToolActionReviewUnavailableError,
  toolCallId: string,
): void {
  const providerError = findProviderError(error);
  logException(error, "guardian.action_review.unavailable", {
    ...(providerError ? getProviderErrorAttributes(providerError) : undefined),
    "gen_ai.tool.call.id": toolCallId,
  });
}

export function createToolActionReview(options: {
  context: ToolActionReviewContext;
  guardian(batch: GuardianBatch): Guardian;
  onDecision(event: {
    toolCallId: string;
    toolName: string;
    decision: Review;
  }): Promise<void>;
  rejectionCounts?: ToolActionRejectionCounts;
}): ToolActionReview {
  const pendingRejections = new Map<string, ToolActionRejectionMarker>();
  const counts = {
    ...(options.rejectionCounts ?? { consecutive: 0, turn: 0 }),
  };
  const attempts = new Map<string, AttemptState>();

  const reviewSteps = async (
    actions: readonly ToolAction[],
    signal: AbortSignal | undefined,
  ): Promise<ReviewStep[]> => {
    const prepared = await mapBounded(
      actions,
      async (action): Promise<PreparedReview | ReviewStep> => {
        try {
          return (
            (await prepareToolActionReview(action, options.context)) ?? {
              kind: "skipped",
            }
          );
        } catch (error) {
          if (signal?.aborted) {
            throw error;
          }
          return unavailableStep(error);
        }
      },
      MAX_CONCURRENT_PREPARATIONS,
    );
    const reviews = prepared.filter(
      (entry): entry is PreparedReview => !("kind" in entry),
    );
    const runGuardian = async (
      batch: readonly PreparedReview[],
    ): Promise<Review[]> => {
      const open = batch.filter((review) => !toolDenial(review.action));
      const reviewed = open.length > 0 ? await reviewByGuardian(open) : [];
      return batch.map(
        (review) =>
          toolDenial(review.action) ?? reviewed[open.indexOf(review)]!,
      );
    };
    const reviewByGuardian = async (
      batch: readonly PreparedReview[],
    ): Promise<Review[]> => {
      const request: ReviewRequest = {
        actions: batch.map((review) => review.action),
        messages: guardianMessages(batch[0]!.proposal),
      };
      if (request.actions.some((action) => action.tool === "bash")) {
        request.sandbox = sandboxFacts(
          options.context.plugins.registrations.map(
            (plugin) => plugin.manifest,
          ),
          options.context.app.config.trust.allowedDomains,
        );
      }
      const decisions = await options
        .guardian({ proposals: batch.map((review) => review.proposal) })
        .review(request, signal ?? new AbortController().signal);
      if (decisions.length !== batch.length) {
        throw new Error("Guardian must return one Review per action.");
      }
      return decisions;
    };
    const reviewAlone = async (
      review: PreparedReview,
    ): Promise<Review | { failure: unknown }> => {
      try {
        return (await runGuardian([review]))[0]!;
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        return { failure: error };
      }
    };
    let results: Array<Review | { failure: unknown }> = [];
    if (reviews.length === 1) {
      results = [await reviewAlone(reviews[0]!)];
    } else if (reviews.length > 1) {
      try {
        results = await runGuardian(reviews);
      } catch (error) {
        if (signal?.aborted) {
          throw error;
        }
        results = await mapBounded(
          reviews,
          reviewAlone,
          MAX_CONCURRENT_PREPARATIONS,
        );
      }
    }
    let next = 0;
    const indexes = prepared.map((entry) =>
      "kind" in entry ? undefined : next++,
    );
    const steps = await mapBounded(
      prepared,
      async (entry, index): Promise<ReviewStep> => {
        if ("kind" in entry) {
          return entry;
        }
        const decision = results[indexes[index]!]!;
        if ("failure" in decision) {
          return unavailableStep(decision.failure);
        }
        try {
          await options.onDecision({
            toolCallId: actions[index]!.toolCallId,
            toolName: entry.proposal.tool.name,
            decision,
          });
        } catch (error) {
          return unavailableStep(error);
        }
        logActionReviewed(entry.proposal, actions[index]!.toolCallId, decision);
        return { kind: "reviewed", decision, proposal: entry.proposal };
      },
      MAX_CONCURRENT_PREPARATIONS,
    );
    signal?.throwIfAborted();
    return steps;
  };

  const countAttempts = (
    actions: readonly ToolAction[],
    steps: readonly ReviewStep[],
  ) => {
    const states = actions.map((action) => {
      const id = action.attemptId ?? action.toolCallId;
      let state = attempts.get(id);
      if (!state) {
        state = {
          before: counts.consecutive,
          exhausted: false,
          rejected: false,
        };
        attempts.set(id, state);
      }
      return state;
    });
    for (const [index, state] of states.entries()) {
      const step = steps[index]!;
      if (
        step.kind !== "reviewed" ||
        !countReview(counts, state, step.decision.decision)
      ) {
        continue;
      }
      if (
        counts.consecutive < MAX_CONSECUTIVE_REJECTIONS &&
        counts.turn < MAX_TURN_REJECTIONS
      ) {
        continue;
      }
      state.exhausted = true;
      logException(
        new ToolActionReviewLimitError(),
        "guardian.action_review.exhausted",
        {
          "app.guardian.decision": step.decision.decision,
          "app.guardian.rule": step.decision.rule,
          "gen_ai.tool.name": step.proposal.tool.name,
          "gen_ai.tool.call.id": actions[index]!.toolCallId,
        },
      );
    }
    return states;
  };

  const settle = (
    toolCallId: string,
    step: ReviewStep,
    exhausted: boolean,
  ): ToolActionReviewResult => {
    if (step.kind === "skipped") {
      return { allowed: true };
    }
    if (step.kind === "unavailable") {
      logReviewUnavailable(step.error, toolCallId);
      return { allowed: false, error: step.error };
    }
    const { decision, proposal } = step;
    if (decision.decision === "allow") {
      return { allowed: true, decision };
    }
    const reviewedAction = projectedRejection(proposal, decision);
    pendingRejections.set(toolCallId, {
      decision: decision.decision,
      priorRejection: reviewedAction,
      reason: reviewedAction.reason,
      version: 1,
    });
    return {
      allowed: false,
      error: new ToolActionRejectedError(decision.decision, decision.reason, {
        instructions: rejectionInstructions(decision.decision, {
          exhausted,
        }),
        rule: decision.rule,
        effect: decision.effect,
      }),
    };
  };

  return {
    mayReview: mayReviewCall,
    async review(actions, signal) {
      return await withSpan(
        "guardian.action_review",
        "guardian.action_review",
        {},
        async () => {
          const steps = await reviewSteps(actions, signal);
          const states = countAttempts(actions, steps);
          return new Map(
            actions.map((action, index) => [
              action.toolCallId,
              settle(
                action.toolCallId,
                steps[index]!,
                states[index]!.exhausted,
              ),
            ]),
          );
        },
        { "app.guardian.batch.size": actions.length },
      );
    },
    projectToolResult(toolCallId, result) {
      return projectToolActionRejection(pendingRejections, toolCallId, result);
    },
  };
}

export async function reviewToolActions(
  actions: readonly ToolAction[],
  review: ToolActionReview | undefined,
  signal?: AbortSignal,
): Promise<Map<string, ToolActionReviewResult>> {
  const ids = new Set(actions.map((action) => action.toolCallId));
  if (ids.size !== actions.length) {
    throw new Error("A tool action batch has a duplicate toolCallId.");
  }
  if (actions.length > MAX_TOOL_ACTION_BATCH) {
    const error = new ToolInputError(
      `Too many tool calls at once (${actions.length}). Action review accepts at most ${MAX_TOOL_ACTION_BATCH} calls at once; issue fewer.`,
    );
    return new Map(
      actions.map((action) => [action.toolCallId, { allowed: false, error }]),
    );
  }
  const mayReview = (action: ToolAction) =>
    review ? review.mayReview(action) : mayNeedReview(action.tool);
  if (!actions.some(mayReview)) {
    return new Map(
      actions.map((action) => [action.toolCallId, { allowed: true }]),
    );
  }
  if (!review) {
    return new Map(
      actions.map((action) => [
        action.toolCallId,
        mayNeedReview(action.tool)
          ? { allowed: false, error: new ToolActionReviewUnavailableError() }
          : { allowed: true },
      ]),
    );
  }
  return await review.review(actions, signal);
}
