import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { eq } from "drizzle-orm";
import type { User } from "@sentry/junior-plugin-api";
import { loadTurnProjection } from "@/threads/projection";
import { contextProvenance } from "@/chat/provenance";
import { nextDetailVersion } from "@/db/thread-detail-version";
import { FORK_NOTE_KEY } from "@/threads/sql/fork-note";
import { withThreadEventLock } from "@/thread-events/lock";
import { webActorFromUser } from "@/chat/actor";
import { recordWebThreadActivity } from "@/threads/actions/web-input";
import { piMessageFromHistoryItem } from "@/core/history/items";
import type { PiMessage } from "@/core/model/pi-messages";
import { loadReplyAgentMessage } from "@/turn-records/reply-agent-message";
import { appendHistoryBase } from "@/core/history/base";
import { juniorThreads } from "@/db/schema";
import { isForkable } from "@/threads/kind-behavior";
import type { ThreadPrivacy } from "@/records/thread-values";
import type { TopLevelThreadKind } from "@/records/thread-values";

const FORK_NOTE =
  "This Thread is a fork: the earlier messages come from another Thread. Its Sandbox files, active work, approvals, credentials, Watches, Automations, and delivery location do not carry over, and earlier file paths and runtime context belong to it. Verify files in the current Sandbox before you use them.";

export class ThreadForkError extends Error {}

export async function forkThreadAtReply(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  input: {
    sourceThreadId: string;
    messageId: string;
    threadId: string;
    viewer: User;
    kind: TopLevelThreadKind;
    visibility: ThreadPrivacy;
    titlePrefix: string;
    instructions: string;
  },
): Promise<{ threadId: string }> {
  const { threadId } = input;
  const executor = app.sql;
  const events = app.stores.events;
  const store = app.stores.threads;
  return withThreadEventLock(executor, input.sourceThreadId, () =>
    withThreadEventLock(executor, threadId, async () => {
      if (await store.get({ threadId })) return { threadId };

      const source = await store.get({
        threadId: input.sourceThreadId,
      });
      if (!source || source.transcriptPurgedAtMs !== undefined) {
        throw new ThreadForkError("The source history is no longer available.");
      }
      if (!isForkable(source)) {
        throw new ThreadForkError("You cannot fork a child conversation.");
      }

      const boundary =
        (await events.loadByIdempotencyKey(
          input.sourceThreadId,
          `message:${input.messageId}:agent`,
        )) ??
        (await loadReplyAgentMessage(
          app,
          input.sourceThreadId,
          input.messageId,
        ));
      const reply =
        boundary?.data.type === "assistant_message"
          ? piMessageFromHistoryItem(boundary.data)
          : undefined;
      if (
        !boundary ||
        reply?.role !== "assistant" ||
        reply.stopReason !== "stop" ||
        reply.content.some((part) => part.type === "toolCall")
      ) {
        throw new ThreadForkError(
          "Choose a completed assistant reply with saved agent history.",
        );
      }

      const projection = await loadTurnProjection(app, {
        threadId: input.sourceThreadId,
        committedSeq: boundary.seq,
        includeTail: false,
      });
      if (!projection?.messages.length) {
        throw new ThreadForkError(
          "The selected history is no longer available.",
        );
      }
      if (hasUnfinishedToolCalls(projection.messages)) {
        throw new ThreadForkError(
          "This history has unfinished tool calls. Choose another reply.",
        );
      }

      const nowMs = Date.now();
      await recordWebThreadActivity(app, {
        actor: webActorFromUser(input.viewer),
        threadId,
        threadStore: store,
        nowMs,
        rootVisibility: input.visibility,
        rootKind: input.kind,
      });
      await executor
        .db()
        .update(juniorThreads)
        .set({
          forkedFromThreadId: source.threadId,
          title: source.title
            ? `${input.titlePrefix}: ${source.title}`
            : input.titlePrefix,
          detailVersion: nextDetailVersion,
        })
        .where(eq(juniorThreads.threadId, threadId));
      await appendHistoryBase(
        executor,
        threadId,
        {
          sourceThreadId: source.threadId,
          historyVersion: boundary.historyVersion,
          throughSeq: boundary.seq,
        },
        nowMs,
      );
      await events.append(threadId, [
        {
          idempotencyKey: FORK_NOTE_KEY,
          createdAtMs: nowMs,
          data: {
            type: "user_message",
            provenance: contextProvenance,
            content: [
              {
                type: "text",
                text: `${FORK_NOTE}\n${input.instructions}`,
              },
            ],
            timestamp: nowMs,
          },
        },
      ]);
      return { threadId };
    }),
  );
}

function hasUnfinishedToolCalls(messages: readonly PiMessage[]): boolean {
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type === "toolCall") pending.add(part.id);
      }
    } else if (message.role === "toolResult") {
      pending.delete(message.toolCallId);
    }
  }
  return pending.size > 0;
}
