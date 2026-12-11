import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
import { readMessageAttachments } from "@/chat/attachments/input";
import {
  normalizeThreadText,
  upsertThreadMessage,
} from "@/chat/services/thread-memory";
import { appendThreadMessages } from "@/threads/messages";
import type {
  ThreadAuthor,
  ThreadMessage,
  ThreadState,
} from "@/chat/state/thread";
import type { AgentInstructionInput } from "@/chat/agent/types";
import type { InboxItemChangeRecord } from "@/inbox/change-record";
import { eventInboxItemInputs, loadInboxItemInput } from "@/inbox/prompt-input";
import {
  artifactCommentsInput,
  type ArtifactComments,
} from "@/artifacts/comments";
import { isEventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import {
  eventBatchMessageMeta,
  readEventTaskFacts,
  renderEventBatchInputs,
} from "@/chat/events/notification";
import type { EventTaskFacts } from "@/chat/events/watch-creator";
import {
  WORKSPACE_SNAPSHOT_NAMESPACE,
  WORKSPACE_SNAPSHOT_READY_EVENT,
} from "@/chat/sandbox/snapshot/events";
import { renderTaskInput } from "@/chat/task-input";
import {
  switchOnSnapshotReady,
  type SnapshotReadyEvent,
  type SwitchSandbox,
} from "@/workspaces/pending-switch";
import type { MailboxTurnInput } from "@/chat/task-execution/mailbox-turn";
import type { InboundMessage } from "@/chat/task-execution/store";

/**
 * Return the Turn inputs of web Messages, one per non-empty Message, in
 * order. Each one becomes its own prompt content part. A Message that
 * records an answer becomes its Inbox item tag. Artifact comments follow
 * their Message's text as their own part. A batch with only
 * attachments keeps one empty input, so the prompt still has an instruction.
 */
export async function webTurnInputs(
  app: Pick<AppContext, "plugins" | "sql">,
  messages: readonly {
    artifactComments?: ArtifactComments | undefined;
    reviewItemChange?: InboxItemChangeRecord | undefined;
    text: string;
  }[],
): Promise<AgentInstructionInput[]> {
  const inputs = await mapBounded(
    messages,
    async (message): Promise<AgentInstructionInput[]> => {
      const inboxItem = await loadInboxItemInput(app, message.reviewItemChange);
      if (inboxItem) return [inboxItem];
      const text = message.text.trim();
      return [
        ...(text ? [{ kind: "person" as const, text }] : []),
        ...(message.artifactComments
          ? [artifactCommentsInput(message.artifactComments)]
          : []),
      ];
    },
  );
  const flat = inputs.flat();
  return flat.length ? flat : [{ kind: "person", text: "" }];
}

/**
 * Build the transcript Message for one web mailbox Message. Each web Message
 * keeps its own transcript Message and Inbox item change record, so the
 * dashboard shows what each Message did even when several share a Turn.
 */
export function webThreadMessage(
  message: InboundMessage,
  author: ThreadAuthor,
): ThreadMessage {
  const attachments = readMessageAttachments(message.input.attachments);
  const { artifactComments, reviewItemChange } = message.input;
  return {
    id: message.inboundMessageId,
    role: "user",
    text: normalizeThreadText(message.input.text),
    createdAtMs: message.createdAtMs,
    author,
    ...(message.input.authorIdentityId
      ? { authorIdentityId: message.input.authorIdentityId }
      : undefined),
    meta: {
      ...(artifactComments ? { artifactComments } : undefined),
      ...(attachments.length ? { attachments } : undefined),
      explicitMention: true,
      ...(reviewItemChange
        ? { reviewItemChanges: [reviewItemChange] }
        : undefined),
      source: "web",
      // Web input comes from a signed-in person.
      trustedAuthor: true,
    },
  };
}

/**
 * Build the transcript Messages of a new web Turn, in input order. The Turn
 * saves its first input unreplied. `message_handled` records the reply.
 */
export function webTurnInputMessages(
  batch: readonly Pick<MailboxTurnInput, "author" | "message">[],
): ThreadMessage[] {
  return batch.map((entry, index) => {
    const message = webThreadMessage(entry.message, entry.author);
    return index === 0
      ? { ...message, meta: { ...message.meta, replied: false } }
      : message;
  });
}

/**
 * Return the saved input Messages of a resumed Turn in input order. A web
 * batch saves each Message apart. An older Turn saved one joined Message, so
 * its other input ids have no saved Message.
 */
export function savedTurnInputMessages(
  conversation: ThreadState,
  turnMessage: ThreadMessage,
  inputMessageIds: readonly string[] | undefined,
): ThreadMessage[] {
  const saved = (inputMessageIds ?? []).flatMap(
    (id) =>
      conversation.messages.find(
        (message) => message.id === id && message.role === "user",
      ) ?? [],
  );
  return saved.some((message) => message.id === turnMessage.id)
    ? saved
    : [turnMessage];
}

/**
 * Render the Turn inputs of one new mailbox batch. A parent batch is the
 * parent's task. An Event batch also returns the
 * meta of its one saved Message. A web batch returns one transcript Message
 * per input.
 */
export async function mailboxTurnInputs(
  app: Pick<AppContext, "plugins" | "sql"> & PendingSwitchApp,
  batch: readonly MailboxTurnInput[],
  fromParent: boolean,
): Promise<{
  eventMeta: ReturnType<typeof eventBatchMessageMeta>;
  inputs: AgentInstructionInput[];
  switchPendingWorkspaces?: SwitchPendingWorkspaces | undefined;
  webInputMessages: ThreadMessage[];
}> {
  const messages = batch.map((entry) => entry.message);
  if (fromParent) {
    return {
      eventMeta: {},
      inputs: batch.map(({ message, requestText }) => ({
        kind: "runtime",
        text: message.input.text.trim(),
        ...(requestText ? { requestText } : undefined),
      })),
      webInputMessages: [],
    };
  }
  if (isEventMailboxMetadata(messages[0]?.input.metadata)) {
    const rendered = await eventInboxItemInputs(app, messages);
    return {
      eventMeta: eventBatchMessageMeta(messages),
      inputs: renderEventBatchInputs(messages, rendered),
      switchPendingWorkspaces: pendingSwitchInputs(app, messages, rendered),
      webInputMessages: [],
    };
  }
  return {
    eventMeta: {},
    inputs: await webTurnInputs(
      app,
      messages.map((message) => message.input),
    ),
    webInputMessages: webTurnInputMessages(batch),
  };
}

type PendingSwitchApp = Parameters<typeof switchOnSnapshotReady>[0];
type SwitchPendingWorkspaces = (
  switchSandbox: SwitchSandbox,
  signal?: AbortSignal,
) => Promise<AgentInstructionInput[]>;

// Main's pending switches (`workspaces/pending-switch.ts`): once the run has
// its sandbox, switch it for the batch's snapshot ready Events, and render
// the batch again with each outcome.
function pendingSwitchInputs(
  app: PendingSwitchApp,
  messages: readonly InboundMessage[],
  rendered: Parameters<typeof renderEventBatchInputs>[1],
): SwitchPendingWorkspaces | undefined {
  const events = messages.flatMap((message): SnapshotReadyEvent[] => {
    const saved = readEventTaskFacts(message);
    const event = saved?.metadata.event;
    return saved &&
      event?.namespace === WORKSPACE_SNAPSHOT_NAMESPACE &&
      event.eventType === WORKSPACE_SNAPSHOT_READY_EVENT
      ? [
          {
            inputId: message.inboundMessageId,
            watchId: saved.watchId,
            facts: saved.facts,
          },
        ]
      : [];
  });
  const conversationId = messages[0]?.conversationId;
  if (events.length === 0 || !conversationId) return undefined;
  return async (switchSandbox, signal) => {
    const switched = await switchOnSnapshotReady(app, {
      conversationId,
      events,
      switchSandbox,
      signal,
    });
    return renderEventBatchInputs(
      messages.map((message) =>
        withTaskFacts(message, switched.get(message.inboundMessageId)),
      ),
      rendered,
    );
  };
}

function withTaskFacts(
  message: InboundMessage,
  facts: EventTaskFacts | undefined,
): InboundMessage {
  const metadata = message.input.metadata;
  if (!facts || !isEventMailboxMetadata(metadata)) return message;
  return {
    ...message,
    input: {
      ...message.input,
      text: renderTaskInput({
        ...facts,
        event: metadata.event.eventType,
        source: metadata.event.namespace,
      }),
      metadata: { ...metadata, task: facts },
    },
  };
}

/**
 * Save the switch outcomes in the Turn's saved Event Message, as the prompt
 * shows them, so a resumed Turn and the thread history read them.
 */
export async function saveSwitchedEventText(
  app: Pick<AppContext, "stores">,
  args: {
    conversation: ThreadState;
    conversationId: string;
    messageId: string;
    text: string;
  },
): Promise<void> {
  const saved = args.conversation.messages.find(
    (message) => message.id === args.messageId,
  );
  const text = normalizeThreadText(args.text);
  if (!saved || saved.text === text) return;
  const message = { ...saved, text };
  upsertThreadMessage(args.conversation, message);
  await appendThreadMessages(app.stores.events, {
    conversation: { ...args.conversation, messages: [message] },
    conversationId: args.conversationId,
  });
}
