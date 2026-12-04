/**
 * Owns the execution gate for reviewable tool actions.
 *
 * Deterministic host checks establish authority before the model evaluates
 * untrusted action evidence.
 */
import type { AppContext } from "@/app/context-types";
import type { TurnWatch } from "@/chat/events/watch-creator";
import type { Destination, Source } from "@sentry/junior-plugin-api";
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
import {
  addPriorRejection,
  projectToolActionRejection,
} from "@/chat/guardian/history";
import type {
  Action,
  Guardian,
  Review,
  ReviewRequest,
} from "@/chat/guardian/guardian";
import type {
  RootConversation,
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
import { credentialPlaceholders } from "@/chat/guardian/sandbox-facts";
import {
  mcpCallGuardian,
  type GuardianPlugins,
} from "@/chat/plugins/mcp-call-guardian";
import { pluginGuardianContext } from "@/chat/plugins/guardian-context";
import { guardianContext } from "@/chat/guardian/call-facts";
import * as z from "zod";
import { mapBounded } from "@/chat/fan-out";
import { logException, withSpan } from "@/chat/logging";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

/** Core-owned context used to prepare one exact action for Guardian. */
export interface ToolActionReviewContext {
  /** What a plugin Guardian hook reads its facts with. */
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">;
  actor?: Actor | undefined;
  conversationId: string;
  /** The ids of the Conversation's tree, for the plugins' Guardian hooks. */
  conversationIds: () => Promise<string[]>;
  plugins: GuardianPlugins;
  credentialContext?: CredentialContext | undefined;
  destination: Destination;
  /** The Run is a Space's Lead. */
  lead?: boolean;
  source: Source;
  userIntent?: () => string;
  evidence?: () => ToolActionEvidence;
  /** Read the Run's own Conversation when an action needs review. */
  rootConversation?: () => Promise<RootConversation>;
  /** The agent Guardian reviews, so it also reviews `AGENT_REVIEWED_TOOLS`. */
  agentReviews?: boolean;
  /** The Watch that started the Turn. Set for the agent Guardian only. */
  watch?: TurnWatch | undefined;
  /**
   * The repositories of the active Workspace. Set for the agent Guardian,
   * which reads the plugins' `guardian.context`.
   */
  workspaceRepos?: () => Promise<Array<{ provider: string; repo: string }>>;
}

/** One exact tool call that the agent asked to run. */
export interface ToolAction {
  toolCallId: string;
  toolName: string;
  tool: AnyToolDefinition;
  input: Record<string, unknown>;
  /**
   * The model tool call that this action is part of. The rejection limit
   * counts each attempt once. Defaults to `toolCallId`.
   */
  attemptId?: string;
  /** Set when a Code Mode script made the call. The gate bounds it. */
  script?: {
    source: string;
    /** Earlier tool calls of the same script, oldest first. */
    calls: Array<{
      input: unknown;
      status: ScriptCallStatus;
      toolName: string;
    }>;
  };
}

/** What the gate gives the Guardian of one batch, besides the request. */
export interface GuardianBatch {
  /** The proposal that the gate built for each action, in order. */
  proposals: readonly ToolActionProposal[];
}

/**
 * Review result for one action. An allowed action has a decision only when
 * Guardian reviewed it. A rejected action has the error that its tool call
 * must fail with.
 */
export type ToolActionReviewResult =
  | { allowed: true; decision?: Review }
  | { allowed: false; error: Error };

/**
 * Review capability used immediately before tool execution. Callers go
 * through `reviewToolActions`, which owns the batch limit.
 */
export interface ToolActionReview {
  /** Whether the review may send the action to Guardian, before metadata. */
  mayReview(action: ToolAction): boolean;
  /** Review a batch of actions. The result has one entry per `toolCallId`. */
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
  "Do not mention Guardian, the runtime, policy, or internal review mechanics.",
].join("\n");

const ACTION_DENIAL_INSTRUCTIONS = [
  "This action was rejected due to unacceptable risk.",
  "The agent must not attempt the same outcome through a workaround, indirect execution, or policy circumvention.",
  "If the reason is missing or withheld authorization and exact confirmation could make the action allowable, ask for that confirmation now, the way your instructions say to ask. Name the exact action, target, and material side effects.",
  "Proceed only with a materially safer alternative. Otherwise, explain the specific risk the way your instructions say to report, without mentioning Guardian or internal review mechanics.",
].join("\n");

const ACTION_REVIEW_LIMIT_INSTRUCTIONS = [
  "This action was rejected due to unacceptable risk.",
  "Action review rejected three consecutive tool execution attempts.",
  "Do not retry this action or an equivalent write this turn.",
  "Explain the risk now, directly and concisely, the way your instructions say to report.",
  "Do not mention Guardian, the runtime, policy, or internal review mechanics.",
].join("\n");

/** Rejection instructions for the agent that proposed the action. */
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

/** Expected tool failure when core or Guardian rejects an exact action. */
export class ToolActionRejectedError extends Error {
  readonly decision: Exclude<ToolActionDecision, "allow">;
  readonly reason: string;
  readonly reviewedAction?: ToolActionPriorRejection | undefined;
  readonly rule?: string | undefined;

  constructor(
    decision: Exclude<ToolActionDecision, "allow">,
    reason: string,
    assessment: {
      instructions?: string;
      reviewedAction?: ToolActionPriorRejection;
      rule?: string;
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
    this.reviewedAction = assessment.reviewedAction;
    this.rule = assessment.rule;
  }
}

/** Required review could not run, so the action was not executed. */
export class ToolActionReviewUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super(
      "Required action review is unavailable; the action was not executed.",
      {
        cause: options?.cause,
      },
    );
    this.name = "ToolActionReviewUnavailableError";
  }
}

/** Telemetry-only marker when action review exhausts consecutive rejections. */
export class ToolActionReviewLimitError extends Error {
  constructor() {
    super("Action review rejected three consecutive tool execution attempts.");
    this.name = "ToolActionReviewLimitError";
  }
}

/**
 * True when an `auto` action must enter review. Only our own code can skip
 * it: annotations that it declares on the tool, read-only and not
 * destructive, or a remote MCP tool that the plugin lists by exact name in
 * `mcp.guardian.skipReview`. A remote MCP server's marks are hints, never a
 * reason to skip (`review-by-default`). Missing marks are unknown risk.
 */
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

function actionCredential(
  credentialContext: CredentialContext | undefined,
): ToolActionProposal["context"]["credential"] {
  if (!credentialContext) {
    return undefined;
  }
  const actor =
    "type" in credentialContext.actor
      ? {
          type: "user" as const,
          userId: credentialContext.actor.userId,
        }
      : {
          platform: "system" as const,
          name: credentialContext.actor.name,
        };
  const subject =
    "subject" in credentialContext && credentialContext.subject
      ? {
          allowedWhen: credentialContext.subject.allowedWhen,
          ...("taskId" in credentialContext.subject
            ? { taskId: credentialContext.subject.taskId }
            : undefined),
          type: credentialContext.subject.type,
          userId: credentialContext.subject.userId,
        }
      : undefined;
  return {
    actor,
    ...(subject ? { subject } : undefined),
  };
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

/** Build the bounded wire proposal. Tool metadata is not authority. */
function buildProposal(
  toolName: string,
  tool: AnyToolDefinition,
  input: Record<string, unknown>,
  resolved: ToolApprovalResolution | undefined,
  context: ToolActionReviewContext & {
    actor: Actor;
    conversationId: string;
    userIntent: () => string;
  },
  priorRejections: ToolActionPriorRejection[],
  rootConversation: RootConversation | undefined,
  script: ToolAction["script"],
  described: ActionDescription | undefined,
): ToolActionProposal {
  const credential = actionCredential(context.credentialContext);
  return {
    context: {
      actor: actionActor(context.actor),
      conversationId: context.conversationId,
      ...(credential ? { credential } : undefined),
      destination: context.destination,
      ...(context.lead ? { lead: true as const } : undefined),
      source: context.source,
      userIntent: context.userIntent(),
      ...(context.watch ? { watch: context.watch } : undefined),
    },
    ...(context.evidence ? { evidence: context.evidence() } : undefined),
    input,
    ...(priorRejections.length > 0
      ? {
          priorRejectedActions: priorRejections.map((rejection) => ({
            ...rejection,
          })),
        }
      : undefined),
    ...(rootConversation ? { rootConversation } : undefined),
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

/**
 * Bound the script provenance of one action, so a long script or many
 * earlier calls stay well inside the proposal size limit. Keep the most
 * recent calls, because they are nearest to the action.
 */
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
/** The agent Guardian also stops a Turn after this many (`deny-limit`). */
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

/**
 * A core tool stays outside review unless it opts in. Plugin tools are
 * `auto`, so only a read-only one whose marks cannot change at call time
 * stays outside review.
 */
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

/** Whether the gate sends a call of `tool` to Guardian, given its metadata. */
export function toolActionNeedsReview(
  tool: AnyToolDefinition,
  resolved?: ToolApprovalResolution,
): boolean {
  if (!mayNeedReview(tool)) {
    return false;
  }
  // Each mode other than `auto`, also one that is not known, needs review.
  return tool.approvalMode !== "auto" || autoActionNeedsReview(tool, resolved);
}

/**
 * The action of a tool that has no `guardian` of its own: no target. An MCP
 * call is the exception when its plugin says what the call touches
 * (`mcpCallGuardian`). Without a target, the audience counts as `world`.
 */
export async function undescribedAction(
  toolName: string,
  resolved: ToolApprovalResolution | undefined,
  input: Record<string, unknown>,
  context: Pick<ToolActionReviewContext, "app" | "conversationIds" | "plugins">,
): Promise<ActionDescription> {
  const provider =
    toolName === "callMcpTool" ? resolved?.source?.id : undefined;
  return provider
    ? await mcpCallGuardian({
        app: context.app,
        plugins: context.plugins,
        provider,
        toolName: resolved?.name ?? String(input["tool_name"] ?? ""),
        input: input["arguments"],
        conversationIds: context.conversationIds,
      })
    : {};
}

/** The review of an action that the tool's own code denies. */
function toolDenial(action: Action): Review | undefined {
  const tool = action.toolDecision;
  return tool?.decision === "deny"
    ? {
        decision: "deny",
        reason: `Tool: deny${tool.reason ? ` (${tool.reason})` : ""}. The tool's own check denies this call.`,
      }
    : undefined;
}

/** The plugins' facts about one call, for the agent Guardian. */
async function callContext(
  action: ToolAction,
  tool: string,
  context: ToolActionReviewContext,
): Promise<Pick<Action, "context">> {
  if (!context.workspaceRepos) return {};
  const input =
    action.toolName === "callMcpTool"
      ? z
          .record(z.string(), z.unknown())
          .catch(() => ({}))
          .parse(action.input["arguments"])
      : action.input;
  const { workspaceRepos } = context;
  const lines = await pluginGuardianContext({
    plugins: context.plugins.registrations,
    call: { tool, input },
    ctxFor: (plugin) => ({
      ...guardianContext(context.app, {
        plugin,
        conversationIds: context.conversationIds,
      }),
      workspaceRepos,
    }),
  });
  return lines.length > 0 ? { context: lines } : {};
}

/** One action that Guardian must review, with the gate's proposal for it. */
interface PreparedReview {
  action: Action;
  proposal: ToolActionProposal;
}

/**
 * Tools with no approval mode that only the agent Guardian reviews: each
 * shell command (getsentry/junior#4550), setting a Watch or messaging
 * another agent, which hands work on (`handoff-check`), and configuration
 * changes and maintainer reports, which main does not review.
 */
export const AGENT_REVIEWED_TOOLS: ReadonlySet<string> = new Set([
  "bash",
  "messageAgent",
  "setConfiguration",
  "submitFeedback",
  "watchEvents",
  "watchTimer",
]);

/** Whether the gate reviews this call, before its metadata resolves. */
function mayReviewCall(
  action: ToolAction,
  context: ToolActionReviewContext,
): boolean {
  return AGENT_REVIEWED_TOOLS.has(action.toolName)
    ? context.agentReviews === true
    : mayNeedReview(action.tool);
}

/** Prepare the exact action that Guardian must review, when it must. */
async function prepareToolActionReview(
  action: ToolAction,
  context: ToolActionReviewContext,
  priorRejections: ToolActionPriorRejection[],
): Promise<PreparedReview | undefined> {
  const { tool, input } = action;
  if (!mayReviewCall(action, context)) {
    return;
  }
  const resolved = await tool.resolveApprovalMetadata?.(input);
  if (
    !AGENT_REVIEWED_TOOLS.has(action.toolName) &&
    !toolActionNeedsReview(tool, resolved)
  ) {
    return;
  }
  assertAuthoritativeContext(context);
  // Plugin Guardian hooks feed only the agent Guardian. With it off, no hook
  // runs: the current Guardian gets the core proposal text, and no provider
  // read happens on the review path.
  const agentReviews = context.agentReviews === true;
  const described = agentReviews ? await tool.guardian?.(input) : undefined;
  const proposal = buildProposal(
    action.toolName,
    tool,
    input,
    resolved,
    context,
    priorRejections,
    // Read at review time, so a later message in the root counts.
    await context.rootConversation?.(),
    action.script,
    described,
  );
  return {
    action: {
      tool: proposal.tool.name,
      input,
      ...(agentReviews
        ? (described ??
          (await undescribedAction(action.toolName, resolved, input, context)))
        : undefined),
      summary:
        described?.summary ??
        proposal.tool.proposalDescription ??
        proposal.tool.name,
      ...(resolved?.serverHints
        ? { serverHints: resolved.serverHints }
        : undefined),
      ...(await callContext(action, proposal.tool.name, context)),
    },
    proposal,
  };
}

/**
 * Most actions in one batch. A larger batch is rejected before any review,
 * so one script cannot start many Guardian model calls. 10 is a
 * conservative placeholder. The Code Mode bridge (#1987) sets the final
 * limit and tells the model about it.
 */
export const MAX_TOOL_ACTION_BATCH = 10;

/** Most actions of one batch that the gate prepares or records at once. */
const MAX_CONCURRENT_PREPARATIONS = 4;

/** Outcome of the review step of one action, before gate state changes. */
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

/** Create the review path that prepares actions and enforces decisions. */
export function createToolActionReview(options: {
  context: ToolActionReviewContext;
  /** Make the Guardian that decides the actions of one batch. */
  guardian(batch: GuardianBatch): Guardian;
  /** Persist the Guardian decision before the reviewed action can continue. */
  onDecision(event: {
    toolCallId: string;
    toolName: string;
    decision: Review;
  }): Promise<void>;
  /** Escalate unavailable review to the owning agent-run boundary. */
  onFatal(error: ToolActionReviewUnavailableError): void;
  priorRejections?: ToolActionPriorRejection[];
}): ToolActionReview {
  const priorRejections = [...(options.priorRejections ?? [])];
  const pendingRejections = new Map<string, ToolActionRejectionMarker>();
  let consecutiveRejections = 0;
  let turnRejections = 0;
  const maxTurnRejections = options.context.agentReviews
    ? MAX_TURN_REJECTIONS
    : Infinity;
  /**
   * Rejection state of each attempt, so an attempt counts only once. Pi runs
   * a `codemode` call alone, so no other attempt changes the count while
   * its batches run.
   */
  const attempts = new Map<
    string,
    { before: number; exhausted: boolean; rejected: boolean }
  >();

  /**
   * Prepare each action, send the proposals of the batch to Guardian at
   * once, and record each decision. Gate state does not change here.
   */
  const reviewSteps = async (
    actions: readonly ToolAction[],
    signal: AbortSignal | undefined,
  ): Promise<ReviewStep[]> => {
    // Each action sees the same prior rejections, so the order in which
    // preparations finish cannot change a proposal.
    const rejections = [...priorRejections];
    const prepared = await mapBounded(
      actions,
      async (action): Promise<PreparedReview | ReviewStep> => {
        try {
          return (
            (await prepareToolActionReview(
              action,
              options.context,
              rejections,
            )) ?? { kind: "skipped" }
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
      // The tool's own `deny` holds without a model review.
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
      // A shell command is judged from its text (`sandbox-boundary`), with
      // the credential placeholders of the Sandbox (`placeholders`).
      if (request.actions.some((action) => action.tool === "bash")) {
        request.sandbox = {
          placeholders: credentialPlaceholders(
            options.context.plugins.registrations.map(
              (plugin) => plugin.manifest,
            ),
          ),
        };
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
        // Only an action that cannot be reviewed fails (`bounded-failure`),
        // so a failed batch is reviewed again one action at a time.
        results = await mapBounded(
          reviews,
          reviewAlone,
          MAX_CONCURRENT_PREPARATIONS,
        );
      }
    }
    // The index in the request of each action that needs review.
    let next = 0;
    const indexes = prepared.map((entry) =>
      "kind" in entry ? undefined : next++,
    );
    // Record each decision before its action can continue. A decision that
    // cannot be recorded fails its action like a review that cannot run.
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
        return { kind: "reviewed", decision, proposal: entry.proposal };
      },
      MAX_CONCURRENT_PREPARATIONS,
    );
    signal?.throwIfAborted();
    return steps;
  };

  /**
   * Count each attempt in the batch once, in batch order. An attempt with a
   * rejection adds one to the count from before the attempt, also when it
   * has allowed actions or spans several batches. An attempt with only
   * allowed actions resets the count. Skipped and unavailable actions do
   * not change it. Return the attempt state of each action.
   */
  const countAttempts = (
    actions: readonly ToolAction[],
    steps: readonly ReviewStep[],
  ) => {
    const states = actions.map((action) => {
      const id = action.attemptId ?? action.toolCallId;
      let state = attempts.get(id);
      if (!state) {
        state = {
          before: consecutiveRejections,
          exhausted: false,
          rejected: false,
        };
        attempts.set(id, state);
      }
      return state;
    });
    for (const [index, state] of states.entries()) {
      const step = steps[index]!;
      if (step.kind !== "reviewed" || state.rejected) {
        continue;
      }
      if (step.decision.decision === "allow") {
        // A later action of the same attempt can still add one.
        consecutiveRejections = 0;
        continue;
      }
      state.rejected = true;
      consecutiveRejections = state.before + 1;
      // An ask does not count toward the Turn limit (`deny-limit`).
      if (step.decision.decision === "deny") turnRejections += 1;
      if (
        consecutiveRejections < MAX_CONSECUTIVE_REJECTIONS &&
        turnRejections < maxTurnRejections
      ) {
        continue;
      }
      state.exhausted = true;
      // Keep Sentry visibility for the limit without aborting the run.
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

  /** Apply one review step to gate state and return the action's result. */
  const settle = (
    toolCallId: string,
    step: ReviewStep,
    exhausted: boolean,
  ): ToolActionReviewResult => {
    if (step.kind === "skipped") {
      return { allowed: true };
    }
    if (step.kind === "unavailable") {
      options.onFatal(step.error);
      return { allowed: false, error: step.error };
    }
    const { decision, proposal } = step;
    if (decision.decision === "allow") {
      return { allowed: true, decision };
    }
    const reviewedAction = projectedRejection(proposal, decision);
    addPriorRejection(priorRejections, reviewedAction);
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
        reviewedAction,
        rule: decision.rule,
      }),
    };
  };

  return {
    mayReview: (action) => mayReviewCall(action, options.context),
    async review(actions, signal) {
      // One span per batch. Each review sets `app.guardian.proposal.chars`
      // and, when its model call aborts, `app.guardian.review.aborted_by`
      // (`timeout` or `run`) on it, so a batch of several actions keeps the
      // last value.
      return await withSpan(
        "guardian.action_review",
        "guardian.action_review",
        {},
        async () => {
          const steps = await reviewSteps(actions, signal);
          // Change gate state in batch order, so it does not depend on
          // which review finished first.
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

/**
 * Review a batch of exact tool actions immediately before execution. The
 * result has one entry per `toolCallId`. A batch over
 * `MAX_TOOL_ACTION_BATCH` fails each action before any review; the count
 * includes actions that need no review.
 */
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
  // Without a review, bash stays unreviewed (getsentry/junior#4550).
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
