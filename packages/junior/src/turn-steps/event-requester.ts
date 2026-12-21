import type { AppContext } from "@/app/context-types";
import { asc, eq } from "drizzle-orm";
import { childAgentInput } from "@/chat/child-agents/child-input";
import type { EventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import { watchCreatorSchema } from "@/chat/events/watch-creator";
import {
  findActorIdentityId,
  SYSTEM_IDENTITY_ID,
} from "@/chat/identities/actor";
import { juniorTurnInbox } from "@/db/schema";
import { readThreadRoot } from "@/threads/root";
import type { InboundMessage } from "@/turn-steps/inbound-message";
import { turnInputPayloadSchema } from "./input-payload";
import { inputRequesterIdentityId } from "./input-requester";

async function firstRequesterIdentityId(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<string | undefined> {
  const [first] = await app.sql
    .db()
    .select({
      actorIdentityId: juniorTurnInbox.actorIdentityId,
      payload: juniorTurnInbox.payload,
      requesterIdentityId: juniorTurnInbox.requesterIdentityId,
    })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.threadId, threadId))
    .orderBy(asc(juniorTurnInbox.sentAt), asc(juniorTurnInbox.createdAt))
    .limit(1);
  return first
    ? inputRequesterIdentityId({
        ...first,
        actor: turnInputPayloadSchema.parse(first.payload).actor,
      })
    : undefined;
}

/*
 * TODO(dcramer): Read only the saved requester after 2027-02-01, when every
 * active Watch has one.
 */
async function legacyRequesterIdentityId(
  app: Pick<AppContext, "sql">,
  threadId: string,
  metadata: EventMailboxMetadata,
): Promise<string | undefined> {
  const creator = watchCreatorSchema.safeParse(metadata.watchCreator).data;
  const creatorId =
    creator?.actor && creator.actor.platform !== "system"
      ? await findActorIdentityId(app.sql.db(), creator.actor)
      : undefined;
  return creatorId && creatorId !== SYSTEM_IDENTITY_ID
    ? creatorId
    : (await readThreadRoot(app, threadId))?.actorIdentityId;
}

export async function eventRequesterIdentityId(
  app: Pick<AppContext, "sql">,
  message: InboundMessage,
  metadata: EventMailboxMetadata,
): Promise<string | undefined> {
  if (metadata.requesterIdentityId) return metadata.requesterIdentityId;
  const child = childAgentInput(message);
  return (
    (child ? await firstRequesterIdentityId(app, child.senderId) : undefined) ??
    (await legacyRequesterIdentityId(app, message.threadId, metadata))
  );
}
