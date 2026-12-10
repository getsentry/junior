// The MCP view of one Conversation, as `packages/junior/src/api/mcp/conversation.ts`
// maps it, for the mock MCP tools.
import { isEventMessage } from "../../../packages/junior-dashboard/node_modules/@sentry/junior/dist/api/schema.js";

/** Map the Annotations of a Conversation detail to its linked work. */
export function mcpLinkedWork(detail) {
  return (detail.annotations ?? []).flatMap((annotation) => {
    if (!annotation.url) return [];
    const objectType =
      annotation.objectType ??
      detail.sidebarAnnotations?.find(
        (candidate) => candidate.key === annotation.key,
      )?.objectType ??
      "item";
    const title =
      annotation.kind === "object" && annotation.title !== annotation.label
        ? annotation.title
        : undefined;
    const status = annotation.kind === "object" ? annotation.status : undefined;
    return [
      {
        plugin: annotation.plugin,
        key: annotation.key,
        objectType,
        label: annotation.label,
        ...(title ? { title } : undefined),
        ...(status ? { status } : undefined),
        url: annotation.url,
      },
    ];
  });
}

/** Keep the size, type, and name of each attachment. */
export function mcpAttachments(attachments) {
  return attachments?.length
    ? attachments.map(({ bytes, contentType, filename }) => ({
        bytes,
        contentType,
        filename,
      }))
    : undefined;
}

const DASHBOARD_AVATAR_PREFIX = "/api/people/avatars/";
/** The path prefix of the profile photos that tool results name. */
export const MCP_AVATAR_PREFIX = "/api/mcp/avatars/";

/**
 * Name the author of a Message and give their photo path: the participant
 * behind the Identity, then the stored author. The photo path moves to the
 * MCP edge, which takes the MCP bearer token.
 */
export function mcpAuthor(message, authors) {
  const identity =
    (message.actorIdentityId && authors?.[message.actorIdentityId]) ||
    message.actorIdentity;
  const photo = identity?.avatarUrl;
  return {
    author: identity?.fullName ?? identity?.slackUserName ?? identity?.email,
    authorAvatarUrl: photo?.startsWith(DASHBOARD_AVATAR_PREFIX)
      ? MCP_AVATAR_PREFIX + photo.slice(DASHBOARD_AVATAR_PREFIX.length)
      : undefined,
  };
}

/** Keep the user and assistant Messages of report events, in order. */
export function mcpMessages(events, authors) {
  return events.flatMap((event) => {
    const data = event.data;
    if (data.type !== "message" || data.role === "system") return [];
    const text = data.text ?? "";
    const attachments = mcpAttachments(data.attachments);
    if (!text && !attachments && !data.cards?.length) return [];
    return [
      {
        seq: event.seq,
        messageId: data.messageId,
        createdAt: event.createdAt,
        role: data.role,
        ...mcpAuthor(data, authors),
        text,
        attachments,
        cards: data.cards?.length
          ? data.cards.map(({ key, plugin }) => ({ key, plugin }))
          : undefined,
        events: isEventMessage(data) ? data.events?.length || 1 : undefined,
      },
    ];
  });
}
