import type { AppContext } from "@/app/context-types";
import { isLead } from "@/threads/kind-behavior";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { isEventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import { eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { InboundMessage } from "@/turn-steps/inbound-message";
import { juniorAgentBindings, juniorThreads } from "@/db/schema";
import {
  AGENT_MESSAGE_EVENT_TYPE,
  isAgentUpdateEventType,
} from "./result-event-type";
import type { ChildAgentSender } from "./types";

const parent = alias(juniorThreads, "parent");

type ChildAgentInput = {
  kind: "message" | "reply";
  senderId: string;
};

function childAgentInputKind(
  namespace: string | undefined,
  eventType: string | undefined,
  watchId: string | undefined,
): ChildAgentInput["kind"] | undefined {
  if (namespace !== CORE_EVENT_NAMESPACE || !eventType) {
    return undefined;
  }
  if (eventType === AGENT_MESSAGE_EVENT_TYPE) {
    return "message";
  }
  return isAgentUpdateEventType(eventType) && watchId === undefined
    ? "reply"
    : undefined;
}

export function childAgentInput(
  message: InboundMessage,
): ChildAgentInput | undefined {
  const metadata = message.input.metadata;
  if (!isEventMailboxMetadata(metadata)) {
    return undefined;
  }
  const kind = childAgentInputKind(
    metadata.event.namespace,
    metadata.event.eventType,
    metadata.event.subscriptionId,
  );
  return kind ? { kind, senderId: metadata.event.identifier } : undefined;
}

export async function readChildThreadSender(
  app: Pick<AppContext, "sql">,
  childThreadId: string,
): Promise<ChildAgentSender | undefined> {
  const [row] = await app.sql
    .db()
    .select({
      agentName: juniorAgentBindings.name,
      parentThreadId: parent.threadId,
      grandparentThreadId: parent.parentThreadId,
      parentKind: parent.kind,
      title: juniorThreads.title,
    })
    .from(juniorThreads)
    .innerJoin(parent, eq(parent.threadId, juniorThreads.parentThreadId))
    .leftJoin(
      juniorAgentBindings,
      eq(juniorAgentBindings.childThreadId, juniorThreads.threadId),
    )
    .where(eq(juniorThreads.threadId, childThreadId));
  return row
    ? {
        ...(row.agentName ? { agentName: row.agentName } : undefined),
        childThreadId,
        parentThreadId: row.parentThreadId,
        ...(row.grandparentThreadId ? undefined : { parentIsRoot: true }),
        ...(isLead(row.parentKind) ? { parentIsLead: true } : undefined),
        ...(row.title ? { title: row.title } : undefined),
      }
    : undefined;
}

export async function getChildAgentInputSender(
  app: Pick<AppContext, "sql" | "stores">,
  message: InboundMessage,
  input: ChildAgentInput,
): Promise<ChildAgentSender | undefined> {
  const sender = await readChildThreadSender(app, input.senderId);
  return sender?.parentThreadId === message.threadId ? sender : undefined;
}
