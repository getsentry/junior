import type { AppContext } from "@/app/context-types";
import { eq, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { User } from "@sentry/junior-plugin-api";
import { loadTurnProjection } from "./projection";
import { contextProvenance } from "./provenance";
import { nextDetailVersion } from "./sql/detail-version";
import { withConversationEventLock } from "@/conversation-events/lock";
import { recordWebConversationActivity, webActorFromUser } from "./web-input";
import { piMessageFromHistoryItem } from "@/core/history/items";
import type { PiMessage } from "@/core/model/pi-messages";
import { compat__loadReplyAgentMessage } from "@/delivery/compat__turn-ended";
import { appendHistoryBase } from "@/core/history/base";
import { juniorConversationEvents, juniorConversations } from "@/db/schema";
import { isForkable } from "./kind-behavior";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import type { TopLevelConversationKind } from "./store";

/** Event key of the agent note that follows a fork's inherited history. */
const FORK_NOTE_KEY = "fork:note";

// What every fork at a reply tells the model before its own instructions.
const FORK_NOTE =
  "This Conversation is a fork: the earlier messages come from another Conversation. Its Sandbox files, active work, approvals, credentials, Watches, Automations, and delivery location do not carry over, and earlier file paths and runtime context belong to it. Verify files in the current Sandbox before you use them.";

/** An expected fork failure, such as a reply without saved history. */
export class ConversationForkError extends Error {}

/**
 * Fork a root Conversation at one completed assistant reply: a new web root
 * that reads the source's history through it, through a History base, then
 * one note. It keeps any Turn's prompt, tools, and model, so it reads the
 * source's prompt cache. A retry with the same `conversationId` returns it.
 */
export async function forkConversationAtReply(
  app: Pick<AppContext, "sql" | "stores">,
  input: {
    sourceConversationId: string;
    /** The assistant reply that ends the inherited history. */
    messageId: string;
    /** The id of the new fork. */
    conversationId: string;
    viewer: User;
    kind: TopLevelConversationKind;
    visibility: ConversationPrivacy;
    /** Names the fork, before the source's title, such as `Quick question`. */
    titlePrefix: string;
    /** What the model does in this fork, after the shared fork note. */
    instructions: string;
  },
): Promise<{ conversationId: string }> {
  const { conversationId } = input;
  const executor = app.sql;
  const events = app.stores.events;
  const store = app.stores.conversations;
  // The source lock keeps the fork point stable against appends and
  // compaction. Both locks share one transaction, so a fork row exists only
  // with its complete history. A retry finds that row and returns it.
  return withConversationEventLock(executor, input.sourceConversationId, () =>
    withConversationEventLock(executor, conversationId, async () => {
      if (await store.get({ conversationId })) return { conversationId };

      const source = await store.get({
        conversationId: input.sourceConversationId,
      });
      if (!source || source.transcriptPurgedAtMs !== undefined) {
        throw new ConversationForkError(
          "The source history is no longer available.",
        );
      }
      if (!isForkable(source)) {
        throw new ConversationForkError(
          "You cannot fork a child conversation.",
        );
      }

      // Delivery saves this key with the reply's agent message. Do not guess
      // from timestamps: a fallback reply can have no agent history.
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
        throw new ConversationForkError(
          "Choose a completed assistant reply with saved agent history.",
        );
      }

      // Use the history version at the fork point, even after a compaction.
      const projection = await loadTurnProjection(app, {
        conversationId: input.sourceConversationId,
        committedSeq: boundary.seq,
        includeTail: false,
      });
      if (!projection?.messages.length) {
        throw new ConversationForkError(
          "The selected history is no longer available.",
        );
      }
      if (hasUnfinishedToolCalls(projection.messages)) {
        throw new ConversationForkError(
          "This history has unfinished tool calls. Choose another reply.",
        );
      }

      const nowMs = Date.now();
      await recordWebConversationActivity(app, {
        actor: webActorFromUser(input.viewer),
        conversationId,
        conversationStore: store,
        nowMs,
        rootVisibility: input.visibility,
        rootKind: input.kind,
      });
      await executor
        .db()
        .update(juniorConversations)
        .set({
          forkedFromConversationId: source.conversationId,
          title: source.title
            ? `${input.titlePrefix}: ${source.title}`
            : input.titlePrefix,
          detailVersion: nextDetailVersion,
        })
        .where(eq(juniorConversations.conversationId, conversationId));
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

const forkNote = alias(juniorConversationEvents, "fork_note");

/**
 * SQL filter for event rows that a fork did not copy from its source. Forks
 * made before History bases copied the source rows before their note. Usage
 * and cost reports use it, so copied model calls count only in the source.
 */
export function legacyNotCopiedByFork(): SQL {
  return sql`not exists (
    select 1 from ${juniorConversationEvents} as ${sql.identifier("fork_note")}
    where ${forkNote.conversationId} = ${juniorConversationEvents.conversationId}
      and ${forkNote.idempotencyKey} = ${FORK_NOTE_KEY}
      and ${forkNote.seq} > ${juniorConversationEvents.seq}
  )`;
}
