import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { BaseContext } from "@/base-context";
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

const TITLE_ATTACHMENT_MAX_BYTES = 2_000;

async function ensureThreadTitle(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "plugins" | "catalog"> &
    AttachmentsContext &
    GatewayProvidersContext,
  args: {
    conversation: ThreadState;
    threadId: string;
    threadStore?: Pick<ThreadStore, "get" | "recordActivity">;
    nowMs?: number;
  },
): Promise<string | undefined> {
  const titles = app.threadTitles;
  const pending = titles.get(args.threadId);
  if (pending) {
    return pending;
  }

  const work = ensureThreadTitleOnce(app, {
    ...args,
    modelId: app.config.bot.fastModelId,
  }).finally(() => {
    titles.delete(args.threadId);
  });
  titles.set(args.threadId, work);
  return work;
}

function getRunInputMessage(thread: ThreadState): ThreadMessage | undefined {
  let earliest: ThreadMessage | undefined;
  for (const message of thread.messages) {
    if (
      message.role === "user" &&
      (!earliest || message.createdAtMs < earliest.createdAtMs)
    ) {
      earliest = message;
    }
  }
  return earliest;
}

async function readAttachmentTitleText(
  app: Pick<BaseContext, "sql"> & AttachmentsContext,
  args: { threadId: string; message: ThreadMessage },
): Promise<string> {
  const attachment = args.message.meta?.attachments?.find(
    (file) => file.contentType.startsWith("text/") && file.bytes > 0,
  );
  if (!attachment) return "";
  const record = await readLiveAttachment({
    attachmentId: attachment.id,
    threadId: args.threadId,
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

async function resolveTitleConfiguration(
  app: Pick<BaseContext, "config" | "sql">,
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
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    AttachmentsContext &
    GatewayProvidersContext,
  args: {
    conversation: ThreadState;
    threadId: string;
    threadStore?: Pick<ThreadStore, "get" | "recordActivity">;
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

  const store = args.threadStore ?? app.stores.threads;
  try {
    const stored = await store.get({ threadId: args.threadId });
    if (stored?.title?.trim()) {
      return undefined;
    }
    if (stored && !hasThreadMetadata(stored.kind)) {
      return undefined;
    }
    const titleSourceMessage =
      humanMessage ??
      (stored?.source === "plugin" ? runInputMessage : undefined);
    if (!titleSourceMessage) {
      return undefined;
    }
    const sourceText =
      titleSourceMessage.text.trim() ||
      (await readAttachmentTitleText(app, {
        threadId: args.threadId,
        message: titleSourceMessage,
      }));
    if (!sourceText) {
      return undefined;
    }

    const kind = humanMessage ? "conversation" : "run";
    let title: string | undefined;
    try {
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
        cost: { threadId: args.threadId },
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
    if (!title && kind === "conversation") {
      title = fallbackShortTitle(sourceText, "Thread");
    }
    const normalized = title?.trim();
    if (!normalized) {
      return undefined;
    }

    const activityAtMs = titleSourceMessage.createdAtMs;
    const nowMs = args.nowMs ?? Date.now();
    try {
      await store.recordActivity({
        activityAtMs,
        threadId: args.threadId,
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

export function scheduleThreadTitle(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    ThreadsContext &
    Pick<PluginsContext, "plugins" | "catalog"> &
    AttachmentsContext &
    GatewayProvidersContext,
  args: {
    conversation: ThreadState;
    threadId: string | undefined;
  },
): void {
  if (!args.threadId) {
    return;
  }
  void ensureThreadTitle(app, {
    conversation: args.conversation,
    threadId: args.threadId,
  }).catch((error) => {
    logException(error, "conversation.title.task.failed");
  });
}

export async function settleThreadTitleWork(
  app: Pick<ThreadsContext, "threadTitles">,
  threadId: string,
): Promise<void> {
  await app.threadTitles.get(threadId);
}

export async function resolveThreadTitle(
  app: ThreadsContext,
  args: {
    threadId: string;
    threadStore?: Pick<ThreadStore, "get">;
  },
): Promise<string | undefined> {
  const pending = app.threadTitles.get(args.threadId);
  if (pending) {
    const generated = await pending;
    if (generated?.trim()) {
      return generated.trim();
    }
  }

  const store = args.threadStore ?? app.stores.threads;
  const stored = await store.get({ threadId: args.threadId });
  return stored?.title?.trim() || undefined;
}
