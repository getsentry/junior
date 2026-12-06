import type { User } from "@sentry/junior-plugin-api";
import {
  canBecomeSpaceRoot,
  canMoveToSpace,
  isSpaceRootConversation,
} from "@/chat/conversations/kind-behavior";
import type { AppContext } from "@/app/context-types";
import { getSpaceRoot } from "@/chat/spaces/root";
import { runBestEffort } from "@/chat/logging";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { postSlackMovedNotice } from "@/chat/slack/detach-notice";
import {
  readSpaceRefs,
  setConversationSpace,
} from "@/chat/spaces/conversations";
import { makeSpaceRoot, removeSpaceFromRoot } from "@/chat/spaces/space-root";
import { readSpace, type Space } from "@/chat/spaces/store";
import { throwApiError } from "../http";
import type {
  SetConversationSpaceBody,
  SetConversationSpaceResponse,
  SetConversationSpaceRootBody,
} from "../schema/conversation-space";
import { readConversationAccessFromSql } from "./access";

/**
 * Return the Space that the viewer puts work in. Only a member starts or
 * moves work into a Space, and an archived Space takes no new work.
 */
export async function requireSpaceForWork(
  app: Pick<AppContext, "sql">,
  viewer: User,
  spaceId: string,
): Promise<Space> {
  const space = await readSpace(app, viewer.id, spaceId);
  if (!space) throwApiError(404, "Space was not found.");
  if (space.archivedAt) {
    throwApiError(409, "Restore the Space before you add work to it.");
  }
  if (!space.viewerIsMember) {
    throwApiError(403, "Join the Space to add work to it.");
  }
  return space;
}

/**
 * Put one Conversation in a Space, as a child of the Space's root, or make it
 * a one-off root with null. Only a participant moves it. They must be a
 * member of the Space that it leaves and of the Space that it joins. Only
 * public work moves, and only into a public Space. A move drops a Slack
 * Location, so the Slack thread hears about it once, as on a detach.
 */
export async function setConversationSpaceForViewer(
  app: Pick<AppContext, "config" | "slackAdapter" | "sql" | "state" | "stores">,
  viewer: User,
  conversationId: string,
  body: SetConversationSpaceBody,
): Promise<SetConversationSpaceResponse> {
  const [conversation, access] = await Promise.all([
    app.stores.conversations.get({ conversationId }),
    readConversationAccessFromSql(app.sql.db(), [conversationId], viewer).then(
      (byId) => byId.get(conversationId),
    ),
  ]);
  if (!conversation || !access?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }
  if (!canMoveToSpace(conversation)) {
    throwApiError(
      409,
      "Only a top-level conversation moves. A child agent is in the Space of its root.",
    );
  }
  const currentSpaceId = conversation.spaceId ?? null;
  const target = body.spaceId
    ? await requireSpaceForWork(app, viewer, body.spaceId)
    : undefined;
  const response = {
    space: target ? { id: target.id, name: target.name } : null,
  };
  if (body.spaceId === currentSpaceId) return response;
  if (currentSpaceId) {
    const source = await readSpace(app, viewer.id, currentSpaceId);
    if (source && !source.viewerIsMember) {
      throwApiError(403, "Join the Space that it is in to move it.");
    }
  }
  const root = target ? await getSpaceRoot(app, target.id) : undefined;
  const refusal = await setConversationSpace(
    app,
    conversationId,
    target && root
      ? { rootConversationId: root.conversationId, spaceId: target.id }
      : null,
    currentSpaceId,
  );
  if (refusal === "not_found") throwApiError(404, "Conversation not found.");
  if (refusal === "moved") {
    throwApiError(409, "It moved to another Space. Reload and try again.");
  }
  if (refusal === "private") {
    throwApiError(409, "Only a public conversation can move.");
  }
  if (refusal === "private_space") {
    throwApiError(409, "A conversation can't move into a private Space.");
  }
  const location = conversation.location;
  if (location?.provider === "slack") {
    // Best-effort: the move is saved and dropped the Location, so a retry
    // would not post again.
    await runBestEffort(
      () =>
        runWithSlackInstallation(app, {
          adapter: app.slackAdapter(),
          installation: { teamId: location.teamId },
          task: () => postSlackMovedNotice(app, { conversationId, location }),
        }),
      "conversation.moved_notice.failed",
      { "app.conversation.id": conversationId },
    );
  }
  return response;
}

/**
 * Make one root Conversation the root of a new Space, or turn its Space back
 * into a plain Conversation. Only a participant changes it. The new Space
 * keeps the root's visibility, and its Participants become the members. Only
 * a member removes a Space. That deletes the Space's instructions and
 * configuration, and the root keeps its children.
 */
export async function setConversationSpaceRootForViewer(
  app: Pick<AppContext, "sql" | "stores">,
  viewer: User,
  conversationId: string,
  body: SetConversationSpaceRootBody,
): Promise<SetConversationSpaceResponse> {
  const [conversation, access] = await Promise.all([
    app.stores.conversations.get({ conversationId }),
    readConversationAccessFromSql(app.sql.db(), [conversationId], viewer).then(
      (byId) => byId.get(conversationId),
    ),
  ]);
  if (!conversation || !access?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }
  const spaceRoot = isSpaceRootConversation(conversation);
  if (!body.spaceRoot) {
    if (body.name !== undefined) {
      throwApiError(400, "A name is only for a new Space.");
    }
    if (!conversation.spaceId) return { space: null };
    if (!spaceRoot) {
      throwApiError(
        409,
        "Only a Space's root turns back into a plain conversation.",
      );
    }
    const space = await readSpace(app, viewer.id, conversation.spaceId);
    if (!space?.viewerIsMember) {
      throwApiError(403, "Join the Space to turn it back.");
    }
    const removed = await removeSpaceFromRoot(app, {
      conversationId,
      spaceId: space.id,
    });
    if (!removed) throwApiError(409, "It changed. Reload and try again.");
    return { space: null };
  }
  if (spaceRoot && conversation.spaceId) {
    const ref = (await readSpaceRefs(app.sql.db(), [conversation.spaceId])).get(
      conversation.spaceId,
    );
    return { space: ref ?? null };
  }
  if (!canBecomeSpaceRoot(conversation)) {
    throwApiError(
      409,
      "Only a top-level conversation that is in no Space can become a Space.",
    );
  }
  if (conversation.archivedAtMs !== undefined) {
    throwApiError(409, "Restore the conversation before you make it a Space.");
  }
  const name = body.name ?? conversation.title;
  if (!name?.trim()) {
    throwApiError(400, "This conversation has no title. Name the Space.");
  }
  const spaceId = await makeSpaceRoot(app, {
    conversationId,
    creatorUserId: viewer.id,
    ...(body.name ? { name: body.name } : undefined),
  });
  if (!spaceId) throwApiError(409, "It changed. Reload and try again.");
  return { space: { id: spaceId, name } };
}
