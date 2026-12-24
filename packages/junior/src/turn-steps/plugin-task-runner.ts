import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import * as z from "zod";
import { createPluginCache } from "@/chat/plugins/cache";
import type {
  Actor,
  Location,
  PluginRegistration,
  PluginRunContext,
  PluginRunTranscriptEntry,
  PluginRunTranscriptProvenance,
  PluginSessionTaskDefinition,
  PluginTaskContext,
} from "@sentry/junior-plugin-api";
import { pluginRunContextSchema } from "@sentry/junior-plugin-api";
import type { ThreadPrivacy } from "@/records/thread-values";
import { withSpan } from "@/chat/logging";
import { createPluginLogger } from "@/chat/plugins/logging";
import { createPluginThreadEvents } from "@/threads/plugin-events";
import { createPluginTurnEventReader } from "@/chat/plugin-hooks/thread-event-reader";
import {
  createPluginEmbedder,
  createPluginModel,
} from "@/chat/plugin-hooks/model";
import { createPluginModelCostRecorder } from "@/chat/plugin-hooks/model-cost";
import { createPluginState } from "@/chat/plugin-hooks/state";
import type { PiMessage } from "@/core/model/pi-messages";

import {
  getPiMessageRole,
  instructionTextForProjection,
  isToolResultError,
  isToolResultMessage,
  normalizeToolNameFromResult,
  stripRuntimeTurnContext,
} from "@/chat/pi/transcript";
import { getPersistedThreadState } from "@/chat/runtime/thread-state";
import { resolveThreadRouting } from "@/turn-steps/turn-routing";
import { readActorIdentity } from "@/chat/identities/viewer";
import { coerceThreadState } from "@/threads/thread-state";
import { hydrateThreadMessages } from "@/threads/messages";
import type { ThreadMessage } from "@/threads/thread-state";
import { parseSlackMessageTs } from "@/chat/slack-format/timestamp";
import {
  sameActorIdentity,
  type ThreadMessageProvenance,
} from "@/chat/provenance";
import {
  readCompletedTurn,
  type CompletedTurn,
} from "@/turn-steps/completed-turn";
import {
  THREAD_METADATA_TASK,
  updateThreadMetadata,
} from "@/turn-steps/thread-metadata-task";
import { requestWhileSummaryPending } from "@/turn-steps/background-compaction";
import type { BackgroundCompactionQueue } from "@/chat/compaction/background-compaction-queue";
import { getRegistrations } from "@/chat/plugins/registrations";
import type { AppEventPublisher } from "@/chat/plugin-hooks/routes";
import {
  createVercelPluginTaskSender,
  pluginTaskId,
  pluginTaskParamsSchema,
  type PluginTaskParams,
  type PluginTaskQueueMessage,
  type SendPluginTask,
  type SessionPluginTaskMessage,
} from "@/chat/plugins/task-queue";
import { processStartedPluginTask } from "@/chat/plugin-hooks/started-task-runner";
import { createPluginTaskStarter } from "@/chat/plugin-hooks/task-start";
import type { Lock } from "chat";
import { mapBounded } from "@/fan-out";

const PLUGIN_MESSAGE_SEND_CONCURRENCY = 5;

const PLUGIN_TASK_LOCK_TTL_MS = 5 * 60 * 1000;

interface ProcessPluginTaskOptions {
  app: EngineAppContext;
  backgroundCompactionQueue?: BackgroundCompactionQueue | undefined;
  deliveryCount?: number | undefined;
  events?: AppEventPublisher | undefined;
  sendPluginTask?: SendPluginTask | undefined;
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
  return text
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
    .trim();
}

function messageProvenance(
  provenance: ThreadMessageProvenance,
): PluginRunTranscriptProvenance {
  return {
    authority: provenance.authority,
    ...(provenance.actor ? { actor: provenance.actor } : undefined),
  };
}

function runTranscriptEntry(
  message: PiMessage,
  provenance: ThreadMessageProvenance,
  runActor: Actor | undefined,
): PluginRunTranscriptEntry | undefined {
  const role = getPiMessageRole(message);
  if (role === "user" || role === "assistant") {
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

function turnMessagesWithProvenance(
  record: CompletedTurn,
): Array<{ message: PiMessage; provenance: ThreadMessageProvenance }> {
  return record.messages.flatMap(({ message, provenance }) =>
    stripRuntimeTurnContext([message]).map((stripped) => ({
      message: stripped,
      provenance,
    })),
  );
}

function slackContextAuthor(
  location: { teamId: string },
  message: ThreadMessage,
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

function threadMessageTimestampMs(message: ThreadMessage): number | undefined {
  if (message.meta?.slackTs !== undefined) {
    return slackTimestampMs(message.meta.slackTs);
  }
  return Number.isFinite(message.createdAtMs) ? message.createdAtMs : undefined;
}

function messageExistedAtRunCompletion(
  message: ThreadMessage,
  completedAtMs: number,
): boolean {
  const messageTimestampMs = threadMessageTimestampMs(message);
  return (
    messageTimestampMs !== undefined && messageTimestampMs <= completedAtMs
  );
}

async function loadThreadContextTranscriptEntries(
  app: Pick<BaseContext, "state"> & Pick<ThreadsContext, "stores">,
  record: CompletedTurn,
  location: Location | undefined,
  visibility: ThreadPrivacy | undefined,
  runActor: Actor | undefined,
): Promise<PluginRunTranscriptEntry[]> {
  if (location?.provider !== "slack" || visibility !== "public") {
    return [];
  }
  const state = await getPersistedThreadState(app, record.threadId);
  const thread = coerceThreadState(state);
  await hydrateThreadMessages(app, {
    conversation: thread,
    threadId: record.threadId,
  });
  const entries: PluginRunTranscriptEntry[] = [];
  for (const message of thread.messages) {
    if (message.role !== "user") {
      continue;
    }
    if (!messageExistedAtRunCompletion(message, record.completedAtMs)) {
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
  app: Pick<BaseContext, "state">,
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

async function loadPluginRun(
  app: Pick<BaseContext, "config" | "sql" | "state" | "queue"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  params: PluginTaskParams,
): Promise<PluginRunContext> {
  const record = await readCompletedTurn(app, params.sessionId);
  if (!record) {
    throw new Error("Completed plugin task session record is not completed");
  }
  const threadStore = app.stores.threads;
  const routing = await resolveThreadRouting(app, {
    threadId: params.threadId,
    threadStore,
  });
  if (!routing) {
    throw new Error(
      `Thread ${params.threadId} is missing durable routing metadata`,
    );
  }
  /*
   * TODO(dcramer): Remove the session Source fallback after every deployed Turn
   * cursor stores Source.
   */
  const source = record.source ?? routing.source;
  if (!source) {
    throw new Error("Completed plugin task session record is missing Source");
  }
  const thread = await threadStore.get({
    threadId: params.threadId,
  });
  /*
   * TODO(dcramer): Remove the provenance Actor fallback after no deployed Turn
   * cursor can omit Actor.
   */
  const runActor = record.actor ?? record.actors[0];
  const actorUser = runActor
    ? (await readActorIdentity(app, runActor))?.user
    : undefined;
  const runEntries = turnMessagesWithProvenance(record)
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
    await loadThreadContextTranscriptEntries(
      app,
      record,
      thread?.location,
      thread?.visibility,
      runActor,
    )
  ).filter(
    (entry) => entry.type !== "message" || !runMessageTexts.has(entry.text),
  );
  return pluginRunContextSchema.parse({
    ...(actorUser ? { actorUserId: actorUser.id } : undefined),
    completedAtMs: record.completedAtMs,
    threadId: record.threadId,
    destination: routing.destination,
    ...(routing.location ? { locationId: routing.location.id } : undefined),
    actors: record.actors,
    ...(runActor ? { actor: runActor } : undefined),
    runId: record.turnId,
    source,
    transcript: [...contextEntries, ...runEntries],
  });
}

function taskPluginContext(
  plugin: PluginRegistration,
  message: SessionPluginTaskMessage,
  options: ProcessPluginTaskOptions,
): PluginTaskContext {
  const pluginName = plugin.manifest.name;
  const sessionParams = pluginTaskParamsSchema.parse(message.params);
  const onCost = createPluginModelCostRecorder(options.app, {
    threadId: sessionParams.threadId,
    pluginName,
    source: "task",
    turnId: sessionParams.sessionId,
  });
  return {
    db: options.app.sql.db(),
    embedder: createPluginEmbedder(options.app.config, pluginName, {
      onCost,
      signal: options.signal,
    }),
    events: createPluginThreadEvents(options.app, {
      threadId: sessionParams.threadId,
      operationId: pluginTaskId(message),
      plugin,
      turnId: sessionParams.sessionId,
    }),
    id: pluginTaskId(message),
    log: createPluginLogger(pluginName),
    model: createPluginModel(options.app.config, pluginName, plugin.model, {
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
    tasks: createPluginTaskStarter({
      plugin: pluginName,
      send: options.sendPluginTask ?? createVercelPluginTaskSender(options.app),
      tasks: plugin.tasks,
    }),
    threadId: sessionParams.threadId,
    turnEvents: createPluginTurnEventReader(options.app, {
      threadId: sessionParams.threadId,
      plugin,
      turnId: sessionParams.sessionId,
    }),
    turnId: sessionParams.sessionId,
  };
}

function isThreadMetadataTask(message: SessionPluginTaskMessage): boolean {
  return (
    message.plugin === THREAD_METADATA_TASK.plugin &&
    message.name === THREAD_METADATA_TASK.name
  );
}

function findPluginTask(
  app: Pick<PluginsContext, "plugins" | "coreRegistrations">,
  message: SessionPluginTaskMessage,
) {
  const plugin = getRegistrations(app).find(
    (candidate) => candidate.manifest.name === message.plugin,
  );
  if (!plugin?.tasks || !Object.hasOwn(plugin.tasks, message.name)) {
    return undefined;
  }
  const task = plugin.tasks[message.name];
  return task && !task.payload ? { plugin, task } : undefined;
}

export async function scheduleSessionCompletedPluginTasks(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">,
  params: PluginTaskParams,
  send: SendPluginTask,
  { everyTurnOnly = false }: { everyTurnOnly?: boolean } = {},
): Promise<void> {
  const coreParams = pluginTaskParamsSchema.parse(params);
  const tasks = [
    ...sessionTasks(app, "turn_completed", { everyTurnOnly }),
    ...(everyTurnOnly ? [] : [THREAD_METADATA_TASK]),
  ];
  if (tasks.length === 0) {
    return;
  }
  const record = await readCompletedTurn(app, coreParams.sessionId);
  if (!record) {
    throw new Error("Completed plugin task session record is not ready");
  }
  await sendSessionTasks(tasks, coreParams, send);
}

type TaskSchedulingApp = Pick<PluginsContext, "plugins" | "coreRegistrations">;

export async function scheduleTurnStartedPluginTasks(
  app: TaskSchedulingApp,
  params: PluginTaskParams,
  send: SendPluginTask,
): Promise<void> {
  await sendSessionTasks(
    sessionTasks(app, "turn_started"),
    pluginTaskParamsSchema.parse(params),
    send,
  );
}

export async function scheduleTurnEndedPluginTasks(
  app: TaskSchedulingApp,
  params: PluginTaskParams,
  send: SendPluginTask,
): Promise<void> {
  await sendSessionTasks(
    sessionTasks(app, "turn_ended"),
    pluginTaskParamsSchema.parse(params),
    send,
  );
}

function sessionTasks(
  app: TaskSchedulingApp,
  trigger: NonNullable<PluginSessionTaskDefinition["trigger"]>,
  { everyTurnOnly = false }: { everyTurnOnly?: boolean } = {},
): { name: string; plugin: string }[] {
  return getRegistrations(app).flatMap((plugin) =>
    Object.entries(plugin.tasks ?? {})
      .filter(
        ([, task]) =>
          !task.payload &&
          (task.trigger ?? "turn_completed") === trigger &&
          (!everyTurnOnly || task.everyTurn === true),
      )
      .map(([name]) => ({ name, plugin: plugin.manifest.name })),
  );
}

async function sendSessionTasks(
  tasks: readonly { name: string; plugin: string }[],
  params: PluginTaskParams,
  send: SendPluginTask,
): Promise<void> {
  await mapBounded(
    tasks.map(({ name, plugin }) => ({ name, params, plugin })),
    async (message) => {
      await send(message);
    },
    PLUGIN_MESSAGE_SEND_CONCURRENCY,
  );
}

export async function processPluginTask(
  message: PluginTaskQueueMessage,
  options: ProcessPluginTaskOptions,
): Promise<void> {
  if ("payload" in message) {
    const { events, sendPluginTask } = options;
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
    { threadId: params.threadId },
    () =>
      withPluginTaskLock(options.app, pluginTaskId(message), async () => {
        if (isThreadMetadataTask(message)) {
          await updateThreadMetadata(options.app, {
            threadId: params.threadId,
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
        try {
          await resolved.task.run(
            taskPluginContext(resolved.plugin, message, options),
          );
        } finally {
          if (resolved.plugin.hooks?.turnStartSummary) {
            await requestWhileSummaryPending(
              {
                app: options.app,
                bot: options.app.config.bot,
                queue: options.backgroundCompactionQueue,
              },
              { threadId: params.threadId, turnId: params.sessionId },
            );
          }
        }
      }),
    {
      "app.ai.turn.session_id": params.sessionId,
      "app.plugin.name": message.plugin,
      "app.plugin.task": message.name,
    },
  );
}
