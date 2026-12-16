import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import { eventBatchMessageMeta } from "@/chat/events/notification";
import {
  childAgentInput,
  isDroppedChildInput,
  readChildInputDropFacts,
} from "@/chat/child-agents/child-input";
import {
  childInputActor,
  resultAuthorId,
} from "@/chat/child-agents/sender-actors";
import type { Actor, WebActor } from "@/chat/actor";
import type { AgentSteeringMessage } from "@/chat/agent/types";
import {
  buildSteeringPiMessage,
  instructionActorFor,
  withoutSavedSteeringMessages,
} from "@/chat/agent/prompt";
import { readMessageAttachments } from "@/chat/attachments/input";
import { steersOnlyOwnTurn } from "@/threads/kind-behavior";
import { recordTurnInputs } from "@/threads/sql/history";
import { persistThreadMessages } from "@/threads/messages";
import {
  instructionProvenanceFor,
  contextProvenance,
  sameActorIdentity,
} from "@/threads/provenance";
import { legacyWebMailboxMetadataSchema } from "@/threads/web-mailbox";
import {
  normalizeThreadText,
  upsertThreadMessage,
} from "@/chat/services/thread-memory";
import type { ThreadAuthor, ThreadState } from "@/chat/state/thread";
import { getTurnRecord } from "@/chat/task-execution/checkpoint";
import { loadInboxItemInput } from "@/inbox/prompt-input";
import { webThreadMessage } from "@/chat/task-execution/mailbox-input";
import type { InboundMessage } from "@/chat/task-execution/store";
import type { ThreadWorkerContext } from "@/chat/task-execution/worker";

async function steeringMessageFromWeb(
  app: Pick<AppContext, "plugins" | "sql">,
  message: InboundMessage,
  actor: WebActor,
): Promise<AgentSteeringMessage> {
  const storedAttachments = readMessageAttachments(message.input.attachments);
  // An answer steers in as its Inbox item tag.
  const inboxItemInput = await loadInboxItemInput(
    app,
    message.input.reviewItemChange,
  );
  return {
    actor: instructionActorFor(actor),
    ...(inboxItemInput ? { kind: "runtime" as const } : undefined),
    provenance: instructionProvenanceFor(actor),
    text: inboxItemInput?.text ?? message.input.text.trim(),
    timestampMs: message.createdAtMs,
    ...(storedAttachments.length ? { storedAttachments } : undefined),
  };
}

// The initial batch checks both the sender and the Actor. Joining a
// running Turn must check them too, before the input can use its grants.
async function childUpdates(
  app: Pick<AppContext, "sql" | "stores">,
  pending: InboundMessage[],
  actor: Actor,
) {
  const updates = pending.filter(
    (message) =>
      message.source === "event" &&
      message.input.authorId === resultAuthorId(actor) &&
      childAgentInput(message),
  );
  if (!updates.length) return [];
  const stops = await readChildInputDropFacts(app, updates);
  const checked = await mapBounded(updates, async (message) =>
    !isDroppedChildInput(message, stops) &&
    sameActorIdentity(actor, await childInputActor(app, message))
      ? message
      : undefined,
  );
  return checked.filter((message) => message !== undefined);
}

/** Drain one Actor's web inputs or child updates into their running Turn. */
export function createMailboxSteeringDrain(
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
    lead: boolean;
    steering:
      | { kind: "child"; actor: Actor }
      | { kind: "web"; actor: WebActor };
    /** Transcript author of the Turn Actor. */
    author: ThreadAuthor;
    context: ThreadWorkerContext;
    conversation: ThreadState;
    turnId: string;
  },
) {
  const { steering, author, context, conversation, turnId } = args;
  return async (
    accept: (messages: AgentSteeringMessage[]) => Promise<void>,
  ): Promise<AgentSteeringMessage[]> => {
    const accepted: AgentSteeringMessage[] = [];
    await context.attempt.drain(
      async (pending) => {
        const joining =
          steering.kind === "child"
            ? await childUpdates(app, pending, steering.actor)
            : pending.filter(
                (message) =>
                  message.source &&
                  steersOnlyOwnTurn(message.source) &&
                  message.input.authorId === steering.actor.userId &&
                  legacyWebMailboxMetadataSchema.safeParse(
                    message.input.metadata,
                  ).success,
              );
        if (joining.length === 0) return [];

        // Save the transcript Message first. A failed write leaves the input
        // pending instead of missing from the transcript.
        for (const message of joining) {
          upsertThreadMessage(
            conversation,
            steering.kind === "web"
              ? webThreadMessage(message, author)
              : {
                  id: message.inboundMessageId,
                  role: "user",
                  text: normalizeThreadText(message.input.text),
                  createdAtMs: message.createdAtMs,
                  author,
                  ...(message.input.authorIdentityId
                    ? { authorIdentityId: message.input.authorIdentityId }
                    : undefined),
                  meta: {
                    explicitMention: true,
                    replied: false,
                    ...eventBatchMessageMeta([message]),
                  },
                },
          );
        }
        await persistThreadMessages(app, {
          conversation,
          conversationId: context.conversationId,
        });

        if (args.lead && steering.kind === "web") {
          await recordTurnInputs(
            app.sql.db(),
            { conversationId: context.conversationId, turnId },
            joining.map((message) => message.inboundMessageId),
          );
        }

        // An earlier drain can save the messages in the Turn and fail before
        // the mailbox ack. Do not give them to the Turn again.
        const saved =
          (await getTurnRecord(app, context.conversationId, turnId))
            ?.piMessages ?? [];
        const messages = withoutSavedSteeringMessages(
          saved,
          steering.kind === "web"
            ? await mapBounded(joining, (message) =>
                steeringMessageFromWeb(app, message, steering.actor),
              )
            : joining.map((message): AgentSteeringMessage => ({
                kind: "runtime",
                provenance: contextProvenance,
                timestampMs: message.createdAtMs,
                text: message.input.text.trim(),
              })),
          buildSteeringPiMessage,
        );
        if (messages.length > 0) {
          await accept(messages);
          accepted.push(...messages);
        }
        return joining.map((message) => message.inboundMessageId);
      },
      { deferred: steering.kind === "child" },
    );
    return accepted;
  };
}
