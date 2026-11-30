import { createHash } from "node:crypto";
import type { StateAdapter } from "chat";
import type { InboundMessage } from "@/chat/task-execution/store";
import {
  destinationSchema,
  destinationVisibilitySchema,
  isSlackDestination,
  replyAttributionSchema,
  sourceSchema,
  taskOutcomeSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { automationSkillNameSchema } from "@/chat/automations/task";
import { credentialSubjectSchema } from "@/chat/credentials/context";
import { getDb } from "@/chat/db";
import { getStateAdapter } from "@/chat/state/adapter";
import { withLock } from "@/chat/state/locks";
import { JUNIOR_THREAD_STATE_TTL_MS } from "@/chat/state/ttl";
import { recordAutomationExecution } from "@/chat/automations/execution-stats";
import { blockEventAutomation } from "@/chat/event-automations/store";
import { notifyAutomationBlocked } from "@/chat/automations/blocked-notice";
import type {
  BoundDispatchOptions,
  DispatchCreateResult,
  DispatchProjection,
  DispatchRecord,
  DispatchStatus,
} from "./types";

const DISPATCH_PREFIX = "junior:agent_dispatch";
const DISPATCH_LOCK_TTL_MS = 10 * 60 * 1000;
// Duplicate Conversation work deliveries contend for one dispatch. Each holder
// only reads and writes the record and the mailbox append index.
const DISPATCH_LOCK_WAIT_MS = 5_000;
const DISPATCH_MAILBOX_APPEND_INDEX_LOCK_TTL_MS = 10_000;
const DISPATCH_MAILBOX_APPEND_INDEX_MAX_LENGTH = 10_000;

const nonEmptyExactStringSchema = z
  .string()
  .min(1)
  .refine(
    (value) => value === value.trim() && value.toLowerCase() !== "unknown",
  );
const pendingDispatchMailboxAppendIndexSchema = z.array(
  nonEmptyExactStringSchema,
);
const dispatchStatusSchema = z.enum([
  "pending",
  "running",
  "awaiting_resume",
  "completed",
  "failed",
  "blocked",
]);
const dispatchActorSchema = z
  .object({
    platform: z.literal("system"),
    name: nonEmptyExactStringSchema,
  })
  .strict();
const dispatchRecordSchema = z
  .object({
    actor: dispatchActorSchema,
    createdAtMs: z.number().finite(),
    credentialSubject: credentialSubjectSchema.optional(),
    destination: destinationSchema,
    destinationVisibility: destinationVisibilitySchema,
    errorMessage: z.string().optional(),
    id: nonEmptyExactStringSchema,
    idempotencyKey: z.string().min(1),
    input: z.string().min(1),
    metadata: z.record(z.string(), z.string()).optional(),
    plugin: nonEmptyExactStringSchema,
    replyAttribution: replyAttributionSchema.optional(),
    resultMessageTs: z.string().optional(),
    source: sourceSchema,
    outcomes: z.array(taskOutcomeSchema).max(5).optional(),
    skill: automationSkillNameSchema.optional(),
    status: dispatchStatusSchema,
    // Plugin titles may be any non-blank text, including "unknown".
    title: z.string().min(1).optional(),
    updatedAtMs: z.number().finite(),
  })
  .strict()
  .superRefine((record, ctx) => {
    if (!isSlackDestination(record.destination)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Dispatch destination platform must be slack",
        path: ["destination"],
      });
      return;
    }
    const subject = record.credentialSubject;
    if (!subject) {
      return;
    }
    if (subject.allowedWhen === "private-direct-conversation") {
      if (!record.destination.channelId.startsWith("D")) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message:
            "Dispatch credentialSubject requires a private direct Slack destination",
          path: ["credentialSubject"],
        });
        return;
      }
      if (
        subject.binding.type !== "slack-direct-conversation" ||
        subject.binding.teamId !== record.destination.teamId ||
        subject.binding.channelId !== record.destination.channelId
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Dispatch credentialSubject binding must match destination",
          path: ["credentialSubject", "binding"],
        });
      }
      return;
    }
    if (subject.allowedWhen === "timer-watch") {
      // Timer subjects belong to one Watch, never to a dispatch.
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Dispatch credentialSubject cannot use a timer Watch binding",
        path: ["credentialSubject", "allowedWhen"],
      });
      return;
    }
    if (
      subject.binding.type !== subject.allowedWhen ||
      subject.binding.plugin !== record.plugin ||
      subject.binding.taskId !== subject.taskId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "Dispatch credentialSubject binding must match task",
        path: ["credentialSubject", "binding"],
      });
    }
  });

/** Return the durable key for one plugin-facing dispatch projection. */
export function getDispatchStorageKey(id: string): string {
  return `${DISPATCH_PREFIX}:record:${id}`;
}

function dispatchLockKey(id: string): string {
  return `${DISPATCH_PREFIX}:lock:${id}`;
}

function pendingDispatchMailboxAppendIndexKey(): string {
  return `${DISPATCH_PREFIX}:incomplete`;
}

function pendingDispatchMailboxAppendIndexLockKey(): string {
  return `${DISPATCH_PREFIX}:incomplete:lock`;
}

function normalizeMetadata(
  metadata: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!metadata) {
    return undefined;
  }
  const entries = Object.entries(metadata).filter(
    (entry): entry is [string, string] =>
      typeof entry[0] === "string" && typeof entry[1] === "string",
  );
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

const DISPATCH_ID_PREFIX = "agent-dispatch:";

/** Return the stable dispatch id for one plugin idempotency key. */
export function buildDispatchId(
  plugin: string,
  idempotencyKey: string,
): string {
  const digest = createHash("sha256")
    .update(plugin)
    .update("\0")
    .update(idempotencyKey)
    .digest("hex")
    .slice(0, 32);
  return `dispatch_${digest}`;
}

/** Parse one durable dispatch projection record. */
export function parseDispatchRecord(
  value: unknown,
): DispatchRecord | undefined {
  const parsed = dispatchRecordSchema.safeParse(value);
  return parsed.success ? (parsed.data as DispatchRecord) : undefined;
}

/** Return the isolated durable conversation id for one dispatch. */
export function getDispatchConversationId(
  dispatch: Pick<DispatchRecord, "id">,
): string {
  return `${DISPATCH_ID_PREFIX}${dispatch.id}`;
}

/** Return the stable synthetic input message id for one dispatch turn. */
export function getDispatchInputMessageId(dispatchId: string): string {
  return `${DISPATCH_ID_PREFIX}${dispatchId}`;
}

const agentDispatchMailboxMetadataSchema = z
  .object({
    dispatchId: z.string().min(1),
    kind: z.literal("agent_dispatch"),
  })
  .strict();

/** Return the dispatch id of each message that has dispatch metadata. */
export function dispatchIdsInMessages(
  messages: readonly InboundMessage[],
): string[] {
  return messages.flatMap((message) => {
    const parsed = agentDispatchMailboxMetadataSchema.safeParse(
      message.input.metadata,
    );
    return parsed.success ? [parsed.data.dispatchId] : [];
  });
}

/** Parse dispatch routing metadata from durable mailbox messages. */
export function dispatchIdFromMessages(
  messages: readonly InboundMessage[],
): string | undefined {
  if (messages.length === 0) {
    return undefined;
  }
  const parsed = messages.map((message) =>
    agentDispatchMailboxMetadataSchema.safeParse(message.input.metadata),
  );
  if (parsed.every((result) => !result.success)) {
    return undefined;
  }
  if (parsed.some((result) => !result.success)) {
    throw new Error("Conversation mailbox mixes dispatch and provider input");
  }
  const ids = new Set(
    parsed.map((result) => {
      if (!result.success) {
        throw new Error("Dispatch mailbox metadata failed validation");
      }
      return result.data.dispatchId;
    }),
  );
  if (ids.size !== 1) {
    throw new Error("Conversation mailbox contains multiple dispatches");
  }
  return ids.values().next().value;
}

/** Return the stable turn id used by every run of one dispatch. */
export function getDispatchTurnId(dispatchId: string): string {
  return `dispatch:${dispatchId}`;
}

function toDispatchProjection(record: DispatchRecord): DispatchProjection {
  return {
    id: record.id,
    status: record.status,
    ...(record.resultMessageTs
      ? { resultMessageTs: record.resultMessageTs }
      : undefined),
    ...(record.errorMessage
      ? { errorMessage: record.errorMessage }
      : undefined),
  };
}

/** Gate recovery to dispatches that can still make progress. */
export function isTerminalDispatchStatus(status: DispatchStatus): boolean {
  return status === "completed" || status === "failed" || status === "blocked";
}

/** Serialize dispatch projection mutations. */
async function withDispatchLock<T>(
  dispatchId: string,
  task: (state: StateAdapter) => Promise<T>,
): Promise<T> {
  const state = getStateAdapter();
  await state.connect();
  const attempt = await withLock(
    state,
    dispatchLockKey(dispatchId),
    () => task(state),
    { ttlMs: DISPATCH_LOCK_TTL_MS, waitMs: DISPATCH_LOCK_WAIT_MS },
  );
  if (!attempt.acquired) {
    throw new Error(`Could not acquire dispatch lock for ${dispatchId}`);
  }
  return attempt.value;
}

async function putRecord(
  state: StateAdapter,
  record: DispatchRecord,
): Promise<void> {
  const parsed = dispatchRecordSchema.safeParse(record);
  if (!parsed.success) {
    throw new Error(
      `Dispatch record is invalid: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "<root>"} ${issue.message}`)
        .join("; ")}`,
    );
  }
  const next = parsed.data as DispatchRecord;
  await state.set(
    getDispatchStorageKey(next.id),
    next,
    JUNIOR_THREAD_STATE_TTL_MS,
  );
}

async function updatePendingDispatchMailboxAppendIndex(
  state: StateAdapter,
  update: (ids: string[]) => string[],
): Promise<void> {
  const lock = await state.acquireLock(
    pendingDispatchMailboxAppendIndexLockKey(),
    DISPATCH_MAILBOX_APPEND_INDEX_LOCK_TTL_MS,
  );
  if (!lock) {
    throw new Error("Could not acquire dispatch mailbox append index lock");
  }
  try {
    const stored = await state.get(pendingDispatchMailboxAppendIndexKey());
    const ids =
      stored === undefined || stored === null
        ? []
        : pendingDispatchMailboxAppendIndexSchema.parse(stored);
    const next = [...new Set(update([...new Set(ids)]))].slice(
      -DISPATCH_MAILBOX_APPEND_INDEX_MAX_LENGTH,
    );
    if (
      next.length === ids.length &&
      next.every((id, index) => id === ids[index])
    ) {
      return;
    }
    await state.set(
      pendingDispatchMailboxAppendIndexKey(),
      next,
      JUNIOR_THREAD_STATE_TTL_MS,
    );
  } finally {
    await state.releaseLock(lock);
  }
}

/** Load dispatch state for conversation work and plugin projections. */
export async function getDispatchRecord(
  id: string,
): Promise<DispatchRecord | undefined> {
  const state = getStateAdapter();
  await state.connect();
  return parseDispatchRecord(await state.get(getDispatchStorageKey(id)));
}

/** Create a dispatch idempotently within its owner namespace. */
export async function createOrGetDispatch(args: {
  nowMs: number;
  options: BoundDispatchOptions;
  plugin: string;
}): Promise<DispatchCreateResult> {
  const id = buildDispatchId(args.plugin, args.options.idempotencyKey);
  return await withDispatchLock(id, async (state) => {
    const existing = parseDispatchRecord(
      await state.get(getDispatchStorageKey(id)),
    );
    if (existing) {
      return { record: existing, status: "already_exists" };
    }

    const metadata = normalizeMetadata(args.options.metadata);
    const record: DispatchRecord = {
      actor: { platform: "system", name: args.plugin },
      createdAtMs: args.nowMs,
      ...(args.options.credentialSubject
        ? { credentialSubject: args.options.credentialSubject }
        : undefined),
      destination: args.options.destination,
      destinationVisibility: args.options.destinationVisibility,
      id,
      idempotencyKey: args.options.idempotencyKey,
      input: args.options.input,
      ...(metadata ? { metadata } : undefined),
      plugin: args.plugin,
      ...(args.options.replyAttribution
        ? { replyAttribution: args.options.replyAttribution }
        : undefined),
      ...(args.options.outcomes
        ? { outcomes: args.options.outcomes }
        : undefined),
      ...(args.options.skill ? { skill: args.options.skill } : undefined),
      status: "pending",
      source: args.options.source,
      ...(args.options.title?.trim()
        ? { title: args.options.title.trim() }
        : undefined),
      updatedAtMs: args.nowMs,
    };
    // Index first: a crash can leave a harmless dangling id, while writing the
    // record first could lose the only durable reminder to enqueue it.
    await updatePendingDispatchMailboxAppendIndex(state, (ids) =>
      ids.includes(id) ? ids : [...ids, id],
    );
    await putRecord(state, record);
    return { record, status: "created" };
  });
}

async function transitionDispatch(
  id: string,
  transition: (record: DispatchRecord) => DispatchRecord,
): Promise<DispatchRecord | undefined> {
  return await withDispatchLock(id, async (state) => {
    const current = parseDispatchRecord(
      await state.get(getDispatchStorageKey(id)),
    );
    if (!current) {
      return undefined;
    }
    const transitioned = transition(current);
    if (transitioned === current) {
      return current;
    }
    const next = {
      ...transitioned,
      updatedAtMs: Date.now(),
    };
    await putRecord(state, next);
    return next;
  });
}

/** Mark a dispatch projection as actively running. */
export async function markDispatchRunning(
  id: string,
): Promise<DispatchRecord | undefined> {
  return await transitionDispatch(id, (record) =>
    isTerminalDispatchStatus(record.status)
      ? record
      : { ...record, status: "running", errorMessage: undefined },
  );
}

/** Project a durable awaiting-resume turn state to the plugin API. */
export async function markDispatchAwaitingResume(
  id: string,
): Promise<DispatchRecord | undefined> {
  return await transitionDispatch(id, (record) =>
    isTerminalDispatchStatus(record.status)
      ? record
      : {
          ...record,
          status: "awaiting_resume",
        },
  );
}

async function recordEventAutomationExecution(
  previous: DispatchRecord | undefined,
  next: DispatchRecord | undefined,
  status: "blocked" | "completed" | "failed",
): Promise<void> {
  if (!next || next.status !== status || previous?.status === status) return;
  if (next.plugin !== "junior") return;
  const eventAutomationId = next.metadata?.["eventAutomationId"];
  if (!eventAutomationId) return;
  await recordAutomationExecution(eventAutomationId, {
    conversationId: getDispatchConversationId(next),
    dispatchId: next.id,
    errorMessage: next.errorMessage,
    executionId: next.id,
    nowMs: next.updatedAtMs,
    status,
  });
}

/**
 * Project a blocked turn to the plugin API. An Event automation is blocked
 * first, so a retry after a failed write still blocks it. Its creator is told
 * when the block is first stored. The heartbeat blocks a Scheduled automation
 * and tells its creator.
 */
export async function markDispatchBlocked(
  id: string,
  errorMessage: string,
  resultMessageTs?: string,
): Promise<DispatchRecord | undefined> {
  const previous = await getDispatchRecord(id);
  const eventAutomationId = previous?.metadata?.["eventAutomationId"];
  if (
    previous?.plugin === "junior" &&
    eventAutomationId &&
    !isTerminalDispatchStatus(previous.status) &&
    (await blockEventAutomation(getDb(), eventAutomationId, errorMessage))
  ) {
    await notifyAutomationBlocked({
      automationId: eventAutomationId,
      dispatchId: id,
      kind: "event",
      reason: errorMessage,
    });
  }
  const next = await transitionDispatch(id, (record) =>
    isTerminalDispatchStatus(record.status)
      ? record
      : {
          ...record,
          errorMessage,
          ...(resultMessageTs ? { resultMessageTs } : undefined),
          status: "blocked",
        },
  );
  await recordEventAutomationExecution(previous, next, "blocked");
  return next;
}

/** Project a completed turn and its accepted Slack message to the plugin API. */
export async function markDispatchCompleted(
  id: string,
  resultMessageTs?: string,
): Promise<DispatchRecord | undefined> {
  const previous = await getDispatchRecord(id);
  const next = await transitionDispatch(id, (record) =>
    isTerminalDispatchStatus(record.status)
      ? record
      : {
          ...record,
          errorMessage: undefined,
          ...(resultMessageTs ? { resultMessageTs } : undefined),
          status: "completed",
        },
  );
  await recordEventAutomationExecution(previous, next, "completed");
  return next;
}

/** Project a terminal conversation turn failure to the plugin API. */
export async function markDispatchFailed(
  id: string,
  errorMessage: string,
  resultMessageTs?: string,
): Promise<DispatchRecord | undefined> {
  const previous = await getDispatchRecord(id);
  const next = await transitionDispatch(id, (record) =>
    isTerminalDispatchStatus(record.status)
      ? record
      : {
          ...record,
          errorMessage,
          ...(resultMessageTs ? { resultMessageTs } : undefined),
          status: "failed",
        },
  );
  await recordEventAutomationExecution(previous, next, "failed");
  return next;
}

/** Remove a dispatch after its durable mailbox append has succeeded. */
export async function confirmDispatchMailboxAppend(id: string): Promise<void> {
  const state = getStateAdapter();
  await state.connect();
  await updatePendingDispatchMailboxAppendIndex(state, (ids) =>
    ids.filter((candidate) => candidate !== id),
  );
}

/** List dispatches whose durable mailbox append may not have completed. */
export async function listPendingDispatchMailboxAppends(): Promise<string[]> {
  const state = getStateAdapter();
  await state.connect();
  const stored = await state.get(pendingDispatchMailboxAppendIndexKey());
  return stored === undefined || stored === null
    ? []
    : [...new Set(pendingDispatchMailboxAppendIndexSchema.parse(stored))];
}

/** Load the dispatch under lock before its mailbox append becomes visible. */
export async function claimDispatchMailboxAppend(
  id: string,
): Promise<DispatchRecord | undefined> {
  return await withDispatchLock(id, async (state) => {
    return parseDispatchRecord(await state.get(getDispatchStorageKey(id)));
  });
}

/** Return a plugin-scoped dispatch projection without exposing raw runtime state. */
export async function getPluginDispatchProjection(args: {
  id: string;
  plugin: string;
}): Promise<DispatchProjection | undefined> {
  const record = await getDispatchRecord(args.id);
  if (!record || record.plugin !== args.plugin) {
    return undefined;
  }
  return toDispatchProjection(record);
}
