import type { AppContext } from "@/app/context-types";
import { eq, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { User } from "@sentry/junior-plugin-api";
import { loadTurnProjection } from "./projection";
import { contextProvenance } from "./provenance";
import { nextDetailVersion } from "./sql/detail-version";
import { withThreadEventLock } from "@/thread-events/lock";
import { recordWebThreadActivity, webActorFromUser } from "./web-input";
import { piMessageFromHistoryItem } from "@/core/history/items";
import type { PiMessage } from "@/core/model/pi-messages";
import { compat__loadReplyAgentMessage } from "@/delivery/compat__turn-ended";
import { appendHistoryBase } from "@/core/history/base";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import { isForkable } from "./kind-behavior";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import type { TopLevelThreadKind } from "./store";

const FORK_NOTE_KEY = "fork:note";

const FORK_NOTE =
  "This Conversation is a fork: the earlier messages come from another Conversation. Its Sandbox files, active work, approvals, credentials, Watches, Automations, and delivery location do not carry over, and earlier file paths and runtime context belong to it. Verify files in the current Sandbox before you use them.";

export class ThreadForkError extends Error {}

export async function forkThreadAtReply(
  app: Pick<AppContext, "sql" | "stores">,
  input: {
    sourceConversationId: string;
    messageId: string;
    conversationId: string;
    viewer: User;
    kind: TopLevelThreadKind;
    visibility: ThreadPrivacy;
    titlePrefix: string;
    instructions: string;
  },
): Promise<{ conversationId: string }> {
  const { conversationId } = input;
  const executor = app.sql;
  const events = app.stores.events;
  const store = app.stores.conversations;
  return withThreadEventLock(executor, input.sourceConversationId, () =>
    withThreadEventLock(executor, conversationId, async () => {
      if (await store.get({ conversationId })) return { conversationId };

      const source = await store.get({
        conversationId: input.sourceConversationId,
      });
      if (!source || source.transcriptPurgedAtMs !== undefined) {
        throw new ThreadForkError("The source history is no longer available.");
      }
      if (!isForkable(source)) {
        throw new ThreadForkError("You cannot fork a child conversation.");
      }

      const boundary =
        (await events.loadByIdempotencyKey(
          input.sourceConversationId,
          `message:${input.messageId}:agent`,
        )) ??
        (await compat__loadReplyAgentMessage(
          app,
          input.sourceConversationId,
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
        conversationId: input.sourceConversationId,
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
        conversationId,
        conversationStore: store,
        nowMs,
        rootVisibility: input.visibility,
        rootKind: input.kind,
      });
      await executor
        .db()
        .update(juniorThreads)
        .set({
          forkedFromConversationId: source.conversationId,
          title: source.title
            ? `${input.titlePrefix}: ${source.title}`
            : input.titlePrefix,
          detailVersion: nextDetailVersion,
        })
        .where(eq(juniorThreads.conversationId, conversationId));
      await appendHistoryBase(
        executor,
        conversationId,
        {
          sourceConversationId: source.conversationId,
          historyVersion: boundary.historyVersion,
          throughSeq: boundary.seq,
        },
        nowMs,
      );
      await events.append(conversationId, [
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
      return { conversationId };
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

const forkNote = alias(juniorThreadEvents, "fork_note");

export function legacyNotCopiedByFork(): SQL {
  return sql`not exists (
    select 1 from ${juniorThreadEvents} as ${sql.identifier("fork_note")}
    where ${forkNote.conversationId} = ${juniorThreadEvents.conversationId}
      and ${forkNote.idempotencyKey} = ${FORK_NOTE_KEY}
      and ${forkNote.seq} > ${juniorThreadEvents.seq}
  )`;
}
