/**
 * Plugin background-task orchestration.
 *
 * Core schedules tasks from completed sessions and exposes plugins only a
 * bounded run projection rather than live runtime internals or queue
 * payloads.
 */
import type { AppContext } from "@/app/context-types";
import * as z from "zod";
import { createPluginCache } from "@/chat/plugins/cache";
import type {
  Actor,
  Location,
  PluginRegistration,
  PluginRunContext,
  PluginRunTranscriptEntry,
  PluginRunTranscriptProvenance,
  PluginTaskContext,
} from "@sentry/junior-plugin-api";
import { pluginRunContextSchema } from "@sentry/junior-plugin-api";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import { withSpan } from "@/chat/logging";
import { createPluginLogger } from "@/chat/plugins/logging";
import { createPluginConversationEvents } from "@/chat/plugins/conversation-events";
import { createPluginTurnEventReader } from "@/chat/plugins/conversation-event-reader";
import { createPluginEmbedder, createPluginModel } from "@/chat/plugins/model";
import { createPluginModelCostRecorder } from "@/chat/plugins/model-cost";
import { createPluginState } from "@/chat/plugins/state";
import type { PiMessage } from "@/chat/pi/messages";

import {
  getPiMessageRole,
  instructionTextForProjection,
  isToolResultError,
  isToolResultMessage,
  normalizeToolNameFromResult,
  stripRuntimeTurnContext,
} from "@/chat/pi/transcript";
import { getPersistedThreadState } from "@/chat/runtime/thread-state";
import { resolveConversationRouting } from "@/chat/services/turn-session-routing";
import { getDispatchRecord } from "@/chat/agent-dispatch/store";
import { readActorIdentity } from "@/chat/plugins/viewer";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import { hydrateConversationMessages } from "@/chat/conversations/messages";
import type { ConversationMessage } from "@/chat/state/conversation";
import { parseSlackMessageTs } from "@/chat/slack/timestamp";
import {
  sameActorIdentity,
  type ConversationMessageProvenance,
} from "@/chat/conversations/provenance";
import {
  getTurnRecord,
  type TurnRecord,
} from "@/chat/task-execution/checkpoint";
import {
  CONVERSATION_METADATA_TASK,
  updateConversationMetadata,
} from "@/chat/conversations/metadata/task";
import { getRegistrations } from "@/chat/plugins/hooks/registry";
import type { AppEventPublisher } from "@/chat/plugins/hooks/routes";
import {
  pluginTaskId,
  pluginTaskParamsSchema,
  type PluginTaskParams,
  type PluginTaskQueueMessage,
  type PluginTaskSendOptions,
  type SessionPluginTaskMessage,
} from "./task-queue";
import { processStartedPluginTask } from "./started-task-runner";
import type { ShowInboxItem } from "@/chat/inbox-items/changes";
import type { Lock } from "chat";
import { mapBounded } from "@/chat/fan-out";
import { loadTurnStart } from "@/chat/conversations/turn-lifecycle";
import { savedTurnMessages } from "@/chat/task-execution/turn-membership";

// Plugin task messages that one run sends at once.
const PLUGIN_MESSAGE_SEND_CONCURRENCY = 5;

const PLUGIN_TASK_LOCK_TTL_MS = 5 * 60 * 1000;

/**
 * Send one plugin task to its queue. The app chooses the queue: Vercel Queue
 * by default, or an in-process queue.
 */
export type SendPluginTask = (
  message: PluginTaskQueueMessage,
  options?: PluginTaskSendOptions,
) => Promise<void>;

interface ProcessPluginTaskOptions {
  app: AppContext;
  /** Queue delivery of this message, when the queue reports it. */
  deliveryCount?: number | undefined;
  /** Publishes the Events of a started task. */
  events?: AppEventPublisher | undefined;
  /** Sends the tasks that a started task starts. */
  sendPluginTask?: SendPluginTask | undefined;
  /** Shows an Inbox item that a started task changed. */
  showInboxItem?: ShowInboxItem | undefined;
  signal?: AbortSignal;
}

const textPartSchema = z.object({ type: z.literal("text"), text: z.string() });

function textPart(value: unknown): string | undefined {
  return textPartSchema.safeParse(value).data?.text;
}

function messageText(message: PiMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") {
    return sanitizeText(content);
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return sanitizeText(content.map(textPart).filter(Boolean).join("\n"));
}

function toolResultText(message: PiMessage): string {
  const record = message as PiMessage & Record<string, unknown>;
  const parts = [
    messageText(message),
    record["output"],
    record["result"],
    record["stdout"],
    record["stderr"],
    record["toolResult"],
  ].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  return sanitizeText(parts.join("\n"));
}

function sanitizeText(text: string): string {
  return (
    text
      // Provider tool output, not a Junior prompt tag: redact its payload.
      .replace(
        // oxlint-disable-next-line junior/no-prompt-tag-matching
        /<data_base64>[\s\S]*?<\/data_base64>/g,
        // oxlint-disable-next-line junior/no-hand-built-prompt-tags
        "<data_base64>[omitted]</data_base64>",
      )
      .replace(
        /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi,
        "[image data omitted]",
      )
      .replaceAll("\u0000", " ")
      .trim()
  );
}

/** Build the transcript provenance for a user message from its Pi provenance. */
function messageProvenance(
  provenance: ConversationMessageProvenance,
): PluginRunTranscriptProvenance {
  return {
    authority: provenance.authority,
    ...(provenance.actor ? { actor: provenance.actor } : undefined),
  };
}

function runTranscriptEntry(
  message: PiMessage,
  provenance: ConversationMessageProvenance,
  runActor: Actor | undefined,
): PluginRunTranscriptEntry | undefined {
  const role = getPiMessageRole(message);
  if (role === "user" || role === "assistant") {
    // User entries are instruction-authority evidence, so they must expose only
    // this turn's actual instruction — never the prior-thread context blocks the
    // runtime embeds alongside it, which carry other participants' verbatim text.
    const text =
      role === "user"
        ? instructionTextForProjection(messageText(message))
        : messageText(message);
    if (!text) {
      return undefined;
    }
    if (role === "assistant") {
      return { type: "message", role, text };
    }
    return {
      type: "message",
      role,
      text,
      provenance: messageProvenance(provenance),
      isRunActor: sameActorIdentity(provenance.actor, runActor),
    };
  }

  if (!isToolResultMessage(message)) {
    return undefined;
  }
  const toolName = normalizeToolNameFromResult(message);
  if (!toolName) {
    return undefined;
  }
  const text = toolResultText(message);
  return {
    type: "toolResult",
    toolName,
    isError: isToolResultError(message),
    ...(text ? { text } : undefined),
  };
}

/**
 * The current turn's Pi messages with their aligned provenance, without
 * runtime turn context. Stripping can drop or rewrite messages, so each
 * surviving message keeps the exact provenance recorded for it.
 */
async function turnMessagesWithProvenance(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  record: TurnRecord,
): Promise<
  Array<{ message: PiMessage; provenance: ConversationMessageProvenance }>
> {
  const turnStart = await loadTurnStart(
    app,
    record.conversationId,
    record.turnId,
  );
  return savedTurnMessages(record, turnStart).flatMap(
    ({ message, provenance }) =>
      stripRuntimeTurnContext([message]).map((stripped) => ({
        message: stripped,
        provenance,
      })),
  );
}

/** Recover the Slack context author identity from a persisted thread message. */
function slackContextAuthor(
  location: { teamId: string },
  message: ConversationMessage,
): Actor | undefined {
  const userId = message.author?.userId?.trim();
  if (!userId) {
    return undefined;
  }
  return {
    platform: "slack",
    teamId: location.teamId,
    userId,
    ...(message.author?.userName
      ? { userName: message.author.userName }
      : undefined),
    ...(message.author?.fullName
      ? { fullName: message.author.fullName }
      : undefined),
  };
}

function slackTimestampMs(value: unknown): number | undefined {
  const timestamp = parseSlackMessageTs(value);
  if (!timestamp) {
    return undefined;
  }
  const timestampMs = Number(timestamp) * 1000;
  return Number.isFinite(timestampMs) ? timestampMs : undefined;
}

function conversationMessageTimestampMs(
  message: ConversationMessage,
): number | undefined {
  if (message.meta?.slackTs !== undefined) {
    return slackTimestampMs(message.meta.slackTs);
  }
  return Number.isFinite(message.createdAtMs) ? message.createdAtMs : undefined;
}

function messageExistedAtRunCompletion(
  message: ConversationMessage,
  completedAtMs: number,
): boolean {
  const messageTimestampMs = conversationMessageTimestampMs(message);
  return (
    messageTimestampMs !== undefined && messageTimestampMs <= completedAtMs
  );
}

/**
 * Project bounded public-thread context into the run transcript.
 *
 * Prior public Slack messages from the current Conversation are durable
 * evidence a completed run may have acted on, so passive consumers can cite
 * them. They are always context authority (never instruction), and private or
 * local Conversations add nothing here.
 */
async function loadConversationContextTranscriptEntries(
  app: Pick<AppContext, "state" | "stores">,
  record: TurnRecord,
  location: Location | undefined,
  visibility: ConversationPrivacy | undefined,
  runActor: Actor | undefined,
): Promise<PluginRunTranscriptEntry[]> {
  if (location?.provider !== "slack" || visibility !== "public") {
    return [];
  }
  const state = await getPersistedThreadState(app, record.conversationId);
  const conversation = coerceThreadConversationState(state);
  await hydrateConversationMessages(app, {
    conversation,
    conversationId: record.conversationId,
  });
  const entries: PluginRunTranscriptEntry[] = [];
  for (const message of conversation.messages) {
    if (message.role !== "user") {
      continue;
    }
    if (!messageExistedAtRunCompletion(message, record.updatedAtMs)) {
      continue;
    }
    const text = sanitizeText(message.text);
    if (!text) {
      continue;
    }
    const author = slackContextAuthor(location, message);
    entries.push({
      type: "message",
      role: "user",
      text,
      provenance: {
        authority: "context",
        ...(author ? { actor: author } : undefined),
      },
      isRunActor: sameActorIdentity(author, runActor),
    });
  }
  return entries;
}

async function withPluginTaskLock<T>(
  app: Pick<AppContext, "state">,
  taskId: string,
  callback: () => Promise<T>,
): Promise<T> {
  const state = app.state;
  await state.connect();
  const lock: Lock | null = await state.acquireLock(
    `plugin:task:${taskId}`,
    PLUGIN_TASK_LOCK_TTL_MS,
  );
  if (!lock) {
    throw new Error(`Could not acquire plugin task lock for ${taskId}`);
  }

  try {
    return await callback();
  } finally {
    await state.releaseLock(lock);
  }
}

/** Load the bounded completed-run projection exposed to plugin tasks. */
async function loadPluginRun(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  params: PluginTaskParams,
): Promise<PluginRunContext> {
  const record = await getTurnRecord(
    app,
    params.conversationId,
    params.sessionId,
  );
  if (!record) {
    throw new Error("Completed plugin task session record is unavailable");
  }
  if (record.state !== "completed") {
    throw new Error("Completed plugin task session record is not completed");
  }
  const conversationStore = app.stores.conversations;
  const routing = await resolveConversationRouting(app, {
    conversationId: params.conversationId,
    conversationStore,
  });
  if (!routing) {
    throw new Error(
      `Conversation ${params.conversationId} is missing durable routing metadata`,
    );
  }
  // TODO(dcramer): Remove the session Source fallback after every deployed
  // Turn cursor stores Source.
  const source = record.source ?? routing.source;
  if (!source) {
    throw new Error("Completed plugin task session record is missing Source");
  }
  const conversation = await conversationStore.get({
    conversationId: params.conversationId,
  });
  // The Turn Actor owns the run.
  // TODO(dcramer): Remove the provenance and dispatch Actor fallbacks after no
  // deployed Turn cursor can omit Actor.
  const runActor =
    record.actor ??
    record.actors[0] ??
    (record.dispatchId
      ? (await getDispatchRecord(app, record.dispatchId))?.actor
      : undefined);
  const actorUser = runActor
    ? (await readActorIdentity(app, runActor))?.user
    : undefined;
  const runEntries = (await turnMessagesWithProvenance(app, record))
    .map(({ message, provenance }) =>
      runTranscriptEntry(message, provenance, runActor),
    )
    .filter((entry): entry is PluginRunTranscriptEntry => Boolean(entry));
  const runMessageTexts = new Set(
    runEntries
      .filter((entry) => entry.type === "message")
      .map((entry) => entry.text),
  );
  const contextEntries = (
    await loadConversationContextTranscriptEntries(
      app,
      record,
      conversation?.location,
      conversation?.visibility,
      runActor,
    )
  ).filter(
    (entry) => entry.type !== "message" || !runMessageTexts.has(entry.text),
  );
  return pluginRunContextSchema.parse({
    ...(actorUser ? { actorUserId: actorUser.id } : undefined),
    completedAtMs: record.updatedAtMs,
    conversationId: record.conversationId,
    destination: routing.destination,
    ...(routing.location ? { locationId: routing.location.id } : undefined),
    // Read Actors from the full run record, not the shorter transcript.
    // This includes every Actor that supplied an instruction.
    actors: record.actors,
    ...(runActor ? { actor: runActor } : undefined),
    runId: record.turnId,
    source,
    transcript: [...contextEntries, ...runEntries],
  });
}

/** Build the plugin-facing context for one claimed task attempt. */
function taskPluginContext(
  plugin: PluginRegistration,
  message: SessionPluginTaskMessage,
  options: ProcessPluginTaskOptions,
): PluginTaskContext {
  const pluginName = plugin.manifest.name;
  const sessionParams = pluginTaskParamsSchema.parse(message.params);
  const onCost = createPluginModelCostRecorder(options.app, {
    conversationId: sessionParams.conversationId,
    pluginName,
    source: "task",
    turnId: sessionParams.sessionId,
  });
  return {
    db: options.app.sql.db(),
    embedder: createPluginEmbedder(options.app.config.bot, pluginName, {
      onCost,
      signal: options.signal,
    }),
    events: createPluginConversationEvents(options.app, {
      conversationId: sessionParams.conversationId,
      operationId: pluginTaskId(message),
      plugin,
      turnId: sessionParams.sessionId,
    }),
    id: pluginTaskId(message),
    log: createPluginLogger(pluginName),
    model: createPluginModel(options.app.config.bot, pluginName, plugin.model, {
      onCost,
      signal: options.signal,
    }),
    name: message.name,
    plugin: { name: pluginName },
    cache: createPluginCache(options.app, pluginName),
    run: {
      async load() {
        return await loadPluginRun(options.app, sessionParams);
      },
    },
    state: createPluginState(options.app, pluginName),
    turnEvents: createPluginTurnEventReader(options.app, {
      conversationId: sessionParams.conversationId,
      plugin,
      turnId: sessionParams.sessionId,
    }),
  };
}

function isConversationMetadataTask(
  message: SessionPluginTaskMessage,
): boolean {
  return (
    message.plugin === CONVERSATION_METADATA_TASK.plugin &&
    message.name === CONVERSATION_METADATA_TASK.name
  );
}

function findPluginTask(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  message: SessionPluginTaskMessage,
) {
  const plugin = getRegistrations(app).find(
    (candidate) => candidate.manifest.name === message.plugin,
  );
  if (!plugin?.tasks || !Object.hasOwn(plugin.tasks, message.name)) {
    return undefined;
  }
  const task = plugin.tasks[message.name];
  // A task with a payload runs only when its plugin starts it.
  return task && !task.payload ? { plugin, task } : undefined;
}

/**
 * Schedule the Conversation metadata task and all plugin tasks interested in
 * a completed agent-run session.
 */
export async function scheduleSessionCompletedPluginTasks(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >,
  params: PluginTaskParams,
  send: SendPluginTask,
): Promise<void> {
  const coreParams = pluginTaskParamsSchema.parse(params);
  const tasks = [
    ...getRegistrations(app).flatMap((plugin) =>
      Object.entries(plugin.tasks ?? {})
        .filter(([, task]) => !task.payload)
        .map(([name]) => ({ name, plugin: plugin.manifest.name })),
    ),
    CONVERSATION_METADATA_TASK,
  ];
  const record = await getTurnRecord(
    app,
    coreParams.conversationId,
    coreParams.sessionId,
  );
  if (!record || record.state !== "completed") {
    throw new Error("Completed plugin task session record is not ready");
  }
  const messages = tasks.map(({ name, plugin }) => ({
    name,
    params: coreParams,
    plugin,
  }));
  await mapBounded(
    messages,
    async (message) => {
      await send(message);
    },
    PLUGIN_MESSAGE_SEND_CONCURRENCY,
  );
}

/**
 * Execute one parsed plugin task request in a `plugin.task` span. The span
 * includes the lock wait, because both delay the work that runs the task.
 */
export async function processPluginTask(
  message: PluginTaskQueueMessage,
  options: ProcessPluginTaskOptions,
): Promise<void> {
  if ("payload" in message) {
    const { events, sendPluginTask } = options;
    // Only the app's queue consumers deliver started tasks, and they pass both.
    if (!events || !sendPluginTask) {
      throw new Error(
        "A started plugin task needs the app event publisher and task sender",
      );
    }
    await processStartedPluginTask(options.app, message, {
      ...options,
      events,
      sendPluginTask,
    });
    return;
  }
  const params = pluginTaskParamsSchema.parse(message.params);
  await withSpan(
    `plugin.task ${message.plugin}.${message.name}`,
    "plugin.task",
    { conversationId: params.conversationId },
    () =>
      withPluginTaskLock(options.app, pluginTaskId(message), async () => {
        if (isConversationMetadataTask(message)) {
          await updateConversationMetadata(options.app, {
            conversationId: params.conversationId,
            models: options.app.config.bot,
            turnId: params.sessionId,
          });
          return;
        }
        const resolved = findPluginTask(options.app, message);
        if (!resolved?.task) {
          throw new Error(
            `Plugin task "${message.plugin}.${message.name}" is not registered`,
          );
        }
        await resolved.task.run(
          taskPluginContext(resolved.plugin, message, options),
        );
      }),
    {
      "app.ai.turn.session_id": params.sessionId,
      "app.plugin.name": message.plugin,
      "app.plugin.task": message.name,
    },
  );
}
