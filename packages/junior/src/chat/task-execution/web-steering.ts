import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import type { WebActor } from "@/chat/actor";
import type { AgentSteeringMessage } from "@/chat/agent/types";
import {
  buildSteeringPiMessage,
  instructionActorFor,
  withoutSavedSteeringMessages,
} from "@/chat/agent/prompt";
import { readMessageAttachments } from "@/chat/attachments/input";
import { persistThreadMessages } from "@/threads/messages";
import { instructionProvenanceFor } from "@/threads/provenance";
import { legacyWebMailboxMetadataSchema } from "@/threads/web-mailbox";
import { upsertThreadMessage } from "@/chat/services/thread-memory";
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

function joinsWebTurn(message: InboundMessage, actor: WebActor): boolean {
  return (
    message.source === "web" &&
    message.input.authorId === actor.userId &&
    legacyWebMailboxMetadataSchema.safeParse(message.input.metadata).success
  );
}

export function createWebSteeringCheck(
  context: Pick<ThreadWorkerContext, "attempt">,
  actor: WebActor,
): () => Promise<boolean> {
  return async () => {
    let found = false;
    await context.attempt.drain(async (pending) => {
      found = pending.some((message) => joinsWebTurn(message, actor));
      return [];
    });
    return found;
  };
}

export function createWebSteeringDrain(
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
    actor: WebActor;
    author: ThreadAuthor;
    context: ThreadWorkerContext;
    conversation: ThreadState;
    turnId: string;
  },
) {
  const { actor, author, context, conversation, turnId } = args;
  return async (
    accept: (messages: AgentSteeringMessage[]) => Promise<void>,
  ): Promise<AgentSteeringMessage[]> => {
    const accepted: AgentSteeringMessage[] = [];
    await context.attempt.drain(async (pending) => {
      const joining = pending.filter((message) => joinsWebTurn(message, actor));
      if (joining.length === 0) return [];

      for (const message of joining) {
        upsertThreadMessage(conversation, webThreadMessage(message, author));
      }
      await persistThreadMessages(app, {
        conversation,
        conversationId: context.conversationId,
      });

      const saved =
        (await getTurnRecord(app, context.conversationId, turnId))
          ?.piMessages ?? [];
      const messages = withoutSavedSteeringMessages(
        saved,
        await mapBounded(joining, (message) =>
          steeringMessageFromWeb(app, message, actor),
        ),
        buildSteeringPiMessage,
      );
      if (messages.length > 0) {
        await accept(messages);
        accepted.push(...messages);
      }
      return joining.map((message) => message.inboundMessageId);
    });
    return accepted;
  };
}
