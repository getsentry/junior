import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { readAutomationTitlesByConversationId } from "@/automations/execution-stats";
import { isAgentMessageEventType } from "@/chat/child-agents/result-event-type";
import type { ConversationEvent } from "@/conversations/history";
import { canAccessConversation, readConversationAccessFromSql } from "./access";
import { readFirstHumanMessageTexts } from "./first-message";
import { slackStatsLocationLabel } from "./location-labels";
import { readIdentityActors } from "./participants";
import { readConversationRecordsFromSql } from "./record";
import type { AgentMessagePeer } from "./schema/conversation";
import { conversationSummaryFromStoredConversation } from "./summary";

const MESSAGE_AGENT_TOOL_NAME = "messageAgent";

const receivedMetaSchema = z.object({
  eventType: z.string().refine(isAgentMessageEventType),
  eventIdentifier: z.string().min(1),
  eventSenderActorIdentityId: z.string().min(1).optional(),
});

const assistantContentSchema = z.object({
  type: z.literal("assistant_message"),
  content: z.array(z.unknown()),
});

const messageAgentCallSchema = z.object({
  type: z.literal("toolCall"),
  name: z.literal(MESSAGE_AGENT_TOOL_NAME),
  arguments: z.object({ to: z.string().min(1) }),
});

type PeerRef = { conversationId: string; senderActorIdentityId?: string };

// The other Conversations that one event's agent messages name: the sender
// of a received message, or the `to` of each `messageAgent` call. A `to`
// that is an agent name, such as `parent`, names no stored Conversation.
function eventPeerRefs(event: ConversationEvent): PeerRef[] {
  const { data } = event;
  if (data.type === "message") {
    const meta = receivedMetaSchema.safeParse(data.meta).data;
    return meta
      ? [
          {
            conversationId: meta.eventIdentifier,
            ...(meta.eventSenderActorIdentityId
              ? { senderActorIdentityId: meta.eventSenderActorIdentityId }
              : undefined),
          },
        ]
      : [];
  }
  const content = assistantContentSchema.safeParse(data).data?.content ?? [];
  return content.flatMap((part) => {
    const call = messageAgentCallSchema.safeParse(part).data;
    return call ? [{ conversationId: call.arguments.to }] : [];
  });
}

/**
 * Read, by event seq, the other root of each agent message on one page, and
 * the person whose Turn sent each received one. The agent tree names the
 * rest. Peers follow `policies/conversation-access.md`. Read it only for a
 * viewer who can see this Conversation's private content.
 */
export async function readAgentMessagePeers(
  app: Pick<AppContext, "sql">,
  conversationId: string,
  events: readonly ConversationEvent[],
): Promise<Map<number, AgentMessagePeer[]>> {
  const refsBySeq = new Map(
    events.flatMap((event) => {
      const refs = eventPeerRefs(event);
      return refs.length > 0 ? [[event.seq, refs] as const] : [];
    }),
  );
  if (refsBySeq.size === 0) return new Map();
  const refs = [...refsBySeq.values()].flat();
  const ids = [
    ...new Set(
      refs
        .map((ref) => ref.conversationId)
        .filter((id) => id !== conversationId),
    ),
  ];
  const identityIds = [
    ...new Set(refs.flatMap((ref) => ref.senderActorIdentityId ?? [])),
  ];
  const db = app.sql.db();
  const [access, records, actors] = await Promise.all([
    readConversationAccessFromSql(db, [conversationId, ...ids]),
    readConversationRecordsFromSql(db, ids),
    readIdentityActors(db, identityIds),
  ]);
  const self = access.get(conversationId);
  const peerRecords = [...records.values()].filter((record) => {
    const target = access.get(record.conversation.conversationId);
    return (
      self &&
      target &&
      target.rootConversationId !== self.rootConversationId &&
      canAccessConversation({ requester: self, target })
    );
  });
  const conversations = peerRecords.map((record) => record.conversation);
  const [automationTitles, firstHumanMessageTexts] = await Promise.all([
    readAutomationTitlesByConversationId(app, conversations),
    readFirstHumanMessageTexts(db, conversations),
  ]);
  const peers = new Map(
    peerRecords.map((record) => {
      const id = record.conversation.conversationId;
      // The access rule lets this peer's data into this Conversation, and
      // only its viewers get it, so the peer shows its own title.
      const summary = conversationSummaryFromStoredConversation({
        access: { ...access.get(id)!, canViewPrivateContent: true },
        automationTitle: automationTitles.get(id),
        conversation: record.conversation,
        durationMs: 0,
        firstHumanMessageText: firstHumanMessageTexts.get(id),
        status: record.status,
      });
      const location = slackStatsLocationLabel(summary);
      return [
        id,
        {
          conversationId: id,
          title: summary.displayTitle,
          ...(location && location !== summary.displayTitle
            ? { location }
            : undefined),
        },
      ];
    }),
  );
  return new Map(
    [...refsBySeq].flatMap(([seq, eventRefs]) => {
      const eventPeers = eventRefs.flatMap((ref): AgentMessagePeer[] => {
        const peer = peers.get(ref.conversationId);
        if (!peer) return [];
        const actor = ref.senderActorIdentityId
          ? actors.get(ref.senderActorIdentityId)
          : undefined;
        return [actor ? { ...peer, actor } : peer];
      });
      return eventPeers.length > 0 ? [[seq, eventPeers] as const] : [];
    }),
  );
}
