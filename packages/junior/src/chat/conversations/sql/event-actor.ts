import { and, eq, inArray } from "drizzle-orm";
import * as z from "zod";
import { parseActorUserId } from "@/chat/actor";
import { parseSessionSource } from "@/chat/source";
import { isSlackInput } from "@/chat/conversations/kind-behavior";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { logWarn } from "@/chat/logging";
import type { JuniorSqlDatabase } from "@/db/db";
import {
  juniorConversations,
  juniorDestinations,
  juniorIdentities,
} from "@/db/schema";
import type { ConversationEventData } from "../history";

// Legacy author metadata: drop fields with the wrong type instead of failing.
const authorMetaSchema = z.object({
  author: z.object({
    email: z.string().optional().catch(undefined),
    fullName: z.string().optional().catch(undefined),
    isBot: z.boolean().optional().catch(undefined),
    userId: z.string().optional().catch(undefined),
    userName: z.string().optional().catch(undefined),
  }),
});

function readAuthor(
  meta: unknown,
): z.output<typeof authorMetaSchema>["author"] {
  return authorMetaSchema.safeParse(meta).data?.author ?? {};
}

/** Read the Slack workspace that owns a conversation, when it has one. */
async function loadConversationSlackTenantId(
  executor: JuniorSqlDatabase,
  conversationId: string,
): Promise<string | undefined> {
  return (await loadConversationSlackTenantIds(executor, [conversationId])).get(
    conversationId,
  );
}

/** Read the Slack workspace that owns each conversation, with one query. */
export async function loadConversationSlackTenantIds(
  executor: JuniorSqlDatabase,
  conversationIds: readonly string[],
): Promise<Map<string, string>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await executor
    .db()
    .select({
      conversationId: juniorConversations.conversationId,
      provider: juniorDestinations.provider,
      providerTenantId: juniorDestinations.providerTenantId,
      sessionSource: juniorConversations.sessionSource,
    })
    .from(juniorConversations)
    .leftJoin(
      juniorDestinations,
      eq(juniorDestinations.id, juniorConversations.destinationId),
    )
    .where(inArray(juniorConversations.conversationId, [...conversationIds]));
  const tenants = new Map<string, string>();
  for (const row of rows) {
    const tenantId = conversationSlackTenantId(row);
    if (tenantId) tenants.set(row.conversationId, tenantId);
  }
  return tenants;
}

/**
 * Return the Slack workspace that owns a conversation, from its Slack
 * Destination tenant or its stored Slack session source. A dashboard
 * Destination also has a tenant, such as `web`, which is not a Slack
 * workspace.
 */
export function conversationSlackTenantId(row: {
  provider: string | null | undefined;
  providerTenantId: string | null | undefined;
  sessionSource: unknown;
}): string | undefined {
  const sessionSource = parseSessionSource(row.sessionSource);
  return (
    (row.provider === "slack" ? row.providerTenantId?.trim() : undefined) ||
    (sessionSource?.kind === "slack" ? sessionSource.teamId : undefined)
  );
}

async function findIdentityIdByProviderSubject(
  executor: JuniorSqlDatabase,
  args: {
    provider: string;
    providerSubjectId: string;
    providerTenantId?: string;
  },
): Promise<string | undefined> {
  const rows = await executor
    .db()
    .select({ id: juniorIdentities.id })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.provider, args.provider),
        eq(juniorIdentities.providerSubjectId, args.providerSubjectId),
        args.providerTenantId === undefined
          ? undefined
          : eq(juniorIdentities.providerTenantId, args.providerTenantId),
      ),
    )
    .limit(1);
  return rows[0]?.id;
}

/**
 * Resolve the durable actor identity for one event payload.
 * Ingress sets `authorIdentityId` on new user Messages. A Slack Message that
 * ingress did not see, such as thread history, has `meta.source` `slack`, so
 * its author is a Slack user of the Conversation's workspace. Any other
 * Message without an author Identity finds one only by its author email.
 */
export async function resolveEventActorIdentityId(
  executor: JuniorSqlDatabase,
  args: {
    conversationId: string;
    data: ConversationEventData;
    nowMs: number;
  },
): Promise<string | undefined> {
  const data = args.data;
  if (data.type !== "message" && data.type !== "message_updated") {
    return undefined;
  }
  if (typeof data.authorIdentityId === "string" && data.authorIdentityId) {
    return data.authorIdentityId;
  }
  if (data.role !== "user") {
    return undefined;
  }
  if (data.type === "message") {
    logWarn("conversation.message.author_identity.missing", {
      "app.message.id": data.messageId,
    });
  }

  const author = readAuthor(data.meta);
  if (author.isBot === true) {
    return undefined;
  }
  const userId = parseActorUserId(author.userId);
  if (!userId) {
    return undefined;
  }

  if (isSlackInput(data.meta?.["source"])) {
    const tenantId = await loadConversationSlackTenantId(
      executor,
      args.conversationId,
    );
    // Prefer an exact tenant match when known; otherwise only find an existing
    // identity, so a multi-workspace Slack subject does not get a tenant.
    if (!tenantId) {
      return await findIdentityIdByProviderSubject(executor, {
        provider: "slack",
        providerSubjectId: userId,
      });
    }
    return await resolveActorIdentityId(
      executor,
      {
        platform: "slack",
        teamId: tenantId,
        userId,
        ...(author.email ? { email: author.email } : undefined),
        ...(author.fullName ? { fullName: author.fullName } : undefined),
        ...(author.userName ? { userName: author.userName } : undefined),
      },
      args.nowMs,
    );
  }

  if (typeof author.email !== "string" || !author.email.includes("@")) {
    return undefined;
  }
  return await resolveActorIdentityId(
    executor,
    {
      platform: "web",
      userId,
      email: author.email,
      ...(author.fullName ? { fullName: author.fullName } : undefined),
    },
    args.nowMs,
  );
}

/** Drop payload-only authorIdentityId after lifting it onto the event column. */
export function stripPayloadAuthorIdentityId(
  data: ConversationEventData,
): ConversationEventData {
  if (
    (data.type !== "message" && data.type !== "message_updated") ||
    data.authorIdentityId === undefined
  ) {
    return data;
  }
  const { authorIdentityId: _authorIdentityId, ...rest } = data;
  return rest;
}
