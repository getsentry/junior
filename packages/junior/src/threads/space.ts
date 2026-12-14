import type { User } from "@sentry/junior-plugin-api";
import {
  canBecomeSpaceRoot,
  canMoveToSpace,
  isSpaceRootThread,
} from "@/threads/kind-behavior";
import type { AppContext } from "@/app/context-types";
import { getSpaceRoot } from "@/spaces/root";
import { runBestEffort } from "@/chat/logging";
import { runWithSlackInstallation } from "@/chat/slack/adapter-context";
import { postSlackMovedNotice } from "@/chat/slack/detach-notice";
import { readSpaceRefs, setThreadSpace } from "@/spaces/threads";
import { makeSpaceRoot, removeSpaceFromRoot } from "@/spaces/space-root";
import { readSpace, type Space } from "@/spaces/store";
import { throwApiError } from "@/api/http";
import type { SpaceRefReport } from "@/spaces/schema/space";
import { readThreadAccessFromSql } from "./access";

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

export async function setThreadSpaceForViewer(
  app: Pick<AppContext, "config" | "slackAdapter" | "sql" | "state" | "stores">,
  viewer: User,
  threadId: string,
  body: { spaceId: string | null },
): Promise<{ space: SpaceRefReport | null }> {
  const [conversation, access] = await Promise.all([
    app.stores.conversations.get({ conversationId: threadId }),
    readThreadAccessFromSql(app.sql.db(), [threadId], viewer).then((byId) =>
      byId.get(threadId),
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
  const refusal = await setThreadSpace(
    app,
    threadId,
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
    await runBestEffort(
      () =>
        runWithSlackInstallation(app, {
          adapter: app.slackAdapter(),
          installation: { teamId: location.teamId },
          task: () =>
            postSlackMovedNotice(app, { conversationId: threadId, location }),
        }),
      "conversation.moved_notice.failed",
      { "app.conversation.id": threadId },
    );
  }
  return response;
}

export async function setThreadSpaceRootForViewer(
  app: Pick<AppContext, "sql" | "stores">,
  viewer: User,
  threadId: string,
  body: { spaceRoot: boolean; name?: string | undefined },
): Promise<{ space: SpaceRefReport | null }> {
  const [conversation, access] = await Promise.all([
    app.stores.conversations.get({ conversationId: threadId }),
    readThreadAccessFromSql(app.sql.db(), [threadId], viewer).then((byId) =>
      byId.get(threadId),
    ),
  ]);
  if (!conversation || !access?.isParticipant) {
    throwApiError(404, "Conversation not found.");
  }
  const spaceRoot = isSpaceRootThread(conversation);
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
      conversationId: threadId,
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
    conversationId: threadId,
    creatorUserId: viewer.id,
    ...(body.name ? { name: body.name } : undefined),
  });
  if (!spaceId) throwApiError(409, "It changed. Reload and try again.");
  return { space: { id: spaceId, name } };
}
