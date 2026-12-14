import type { AppContext } from "@/app/context-types";
import { hasThreadMetadata } from "@/threads/kind-behavior";
import type { ThreadStore } from "@/threads/store";
import { readLiveAttachment } from "@/chat/attachments/store";
import { getConfigDefaults } from "@/chat/configuration/defaults";
import { readLocationConfigurationValues } from "@/chat/configuration/sql";
import { logException, logWarn } from "@/chat/logging";
import { completeText } from "@/chat/core-model";
import { getPluginThreadTitleContext } from "@/chat/plugins/thread-title-context";
import { getThreadTitleSourceMessage } from "@/chat/services/thread-memory";
import {
  fallbackShortTitle,
  generateShortTitle,
} from "@/chat/services/short-title";
import type { Destination } from "@sentry/junior-plugin-api";
import type { ThreadMessage, ThreadState } from "@/chat/state/thread";

// The title model reads at most 500 chars of the source, at most 4 bytes each.
const TITLE_ATTACHMENT_MAX_BYTES = 2_000;

/**
 * Set-once conversation title from the earliest human message.
 *
 * One automatic generation path for every surface. Starts only from durable
 * transcript writes via `scheduleThreadTitle`. A dispatched run, such as
 * an automation run, has no human message, so its title comes from the run
 * input. Returns a newly persisted title, or undefined when the conversation
 * is already titled or generation does not apply.
 */
async function ensureThreadTitle(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  args: {
    conversation: ThreadState;
    conversationId: string;
    conversationStore?: Pick<ThreadStore, "get" | "recordActivity">;
    nowMs?: number;
  },
): Promise<string | undefined> {
  const titles = app.conversationTitles;
  const pending = titles.get(args.conversationId);
  if (pending) {
    return pending;
  }

  const work = ensureThreadTitleOnce(app, {
    ...args,
    modelId: app.config.bot.fastModelId,
  }).finally(() => {
    titles.delete(args.conversationId);
  });
  titles.set(args.conversationId, work);
  return work;
}

/** Return the earliest user message, which is the input of a dispatched run. */
function getRunInputMessage(
  conversation: ThreadState,
): ThreadMessage | undefined {
  let earliest: ThreadMessage | undefined;
  for (const message of conversation.messages) {
    if (
      message.role === "user" &&
      (!earliest || message.createdAtMs < earliest.createdAtMs)
    ) {
      earliest = message;
    }
  }
  return earliest;
}

/**
 * Return the start of a Message's first stored text file. The web composer
 * turns a long paste into a file, which leaves the Message with no text.
 */
async function readAttachmentTitleText(
  app: Pick<AppContext, "attachmentStorage" | "sql">,
  args: { conversationId: string; message: ThreadMessage },
): Promise<string> {
  const attachment = args.message.meta?.attachments?.find(
    (file) => file.contentType.startsWith("text/") && file.bytes > 0,
  );
  if (!attachment) return "";
  const record = await readLiveAttachment({
    attachmentId: attachment.id,
    conversationId: args.conversationId,
    db: app.sql,
  });
  if (
    !record?.storageKey ||
    record.storageProvider !== app.attachmentStorage.provider
  ) {
    return "";
  }
  const body = await app.attachmentStorage.get(record.storageKey, {
    start: 0,
    end: Math.min(record.bytes, TITLE_ATTACHMENT_MAX_BYTES) - 1,
  });
  if (!body) return "";
  return new TextDecoder()
    .decode(await new Response(body).arrayBuffer())
    .trim();
}

/**
 * Read config values for title context, such as a default repository. A
 * failed Location read keeps the install defaults, so the title still works.
 */
async function resolveTitleConfiguration(
  app: Pick<AppContext, "config" | "sql">,
  destination: Destination | undefined,
): Promise<Record<string, unknown>> {
  const defaults = getConfigDefaults(app);
  if (destination?.platform !== "slack") return defaults;
  try {
    return {
      ...defaults,
      ...(await readLocationConfigurationValues({
        db: app.sql.db(),
        destination,
      })),
    };
  } catch (error) {
    logWarn("conversation.title.configuration.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return defaults;
  }
}

async function ensureThreadTitleOnce(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  args: {
    conversation: ThreadState;
    conversationId: string;
    conversationStore?: Pick<ThreadStore, "get" | "recordActivity">;
    /** The bot's `fastModelId`, which writes the title. */
    modelId: string;
    nowMs?: number;
  },
): Promise<string | undefined> {
  const humanMessage = getThreadTitleSourceMessage(args.conversation);
  const runInputMessage = humanMessage
    ? undefined
    : getRunInputMessage(args.conversation);
  if (!humanMessage && !runInputMessage) {
    return undefined;
  }

  const store = args.conversationStore ?? app.stores.conversations;
  try {
    const stored = await store.get({ conversationId: args.conversationId });
    // Already titled: generation is done.
    if (stored?.title?.trim()) {
      return undefined;
    }
    if (stored && !hasThreadMetadata(stored.kind)) {
      return undefined;
    }
    // Only dispatched runs use bot-authored input as the title source.
    const titleSourceMessage =
      humanMessage ??
      (stored?.source === "plugin" ? runInputMessage : undefined);
    if (!titleSourceMessage) {
      return undefined;
    }
    const sourceText =
      titleSourceMessage.text.trim() ||
      (await readAttachmentTitleText(app, {
        conversationId: args.conversationId,
        message: titleSourceMessage,
      }));
    if (!sourceText) {
      return undefined;
    }

    const kind = humanMessage ? "conversation" : "run";
    let title: string | undefined;
    try {
      // Run input is task boilerplate; only human messages link objects.
      const context =
        kind === "conversation"
          ? await getPluginThreadTitleContext(app, {
              configuration: await resolveTitleConfiguration(
                app,
                stored?.destination,
              ),
              text: sourceText,
            })
          : undefined;
      title = await generateShortTitle(app, {
        completeText,
        context,
        cost: { conversationId: args.conversationId },
        kind,
        modelId: args.modelId,
        sourceText,
      });
    } catch (error) {
      logWarn("conversation.title.generation.failed", {
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
    }
    // Run input starts with task boilerplate, so a failed run title stays
    // unset and the dashboard keeps its fallback label.
    if (!title && kind === "conversation") {
      title = fallbackShortTitle(sourceText, "Thread");
    }
    const normalized = title?.trim();
    if (!normalized) {
      return undefined;
    }

    // Keep lastActivityAtMs on the source message time. Title generation latency
    // must not reorder conversations by recent activity.
    const activityAtMs = titleSourceMessage.createdAtMs;
    const nowMs = args.nowMs ?? Date.now();
    try {
      await store.recordActivity({
        activityAtMs,
        conversationId: args.conversationId,
        nowMs,
        title: normalized,
      });
    } catch (error) {
      logException(error, "conversation.title.persist.failed");
      return undefined;
    }

    return normalized;
  } catch (error) {
    logException(error, "conversation.title.ensure.failed");
    return undefined;
  }
}

/**
 * Start title work after durable transcript writes. This is the only
 * entry that starts generation; `settleThreadTitleWork` joins it.
 */
export function scheduleThreadTitle(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  args: {
    conversation: ThreadState;
    conversationId: string | undefined;
  },
): void {
  if (!args.conversationId) {
    return;
  }
  void ensureThreadTitle(app, {
    conversation: args.conversation,
    conversationId: args.conversationId,
  }).catch((error) => {
    logException(error, "conversation.title.task.failed");
  });
}

/**
 * Wait for title generation started for one Conversation. The queue worker
 * gives this to `waitUntil` so title work has an owner.
 */
export async function settleThreadTitleWork(
  app: Pick<AppContext, "conversationTitles">,
  conversationId: string,
): Promise<void> {
  await app.conversationTitles.get(conversationId);
}

/**
 * Join in-flight generation when present, otherwise read the stored title.
 * Does not start generation; providers use this only to project a title.
 */
export async function resolveThreadTitle(
  app: Pick<AppContext, "conversationTitles" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: Pick<ThreadStore, "get">;
  },
): Promise<string | undefined> {
  const pending = app.conversationTitles.get(args.conversationId);
  if (pending) {
    const generated = await pending;
    if (generated?.trim()) {
      return generated.trim();
    }
  }

  const store = args.conversationStore ?? app.stores.conversations;
  const stored = await store.get({ conversationId: args.conversationId });
  return stored?.title?.trim() || undefined;
}
