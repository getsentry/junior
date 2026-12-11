import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { setConversationDeliveryForViewer } from "./delivery";
import { renameConversation } from "./rename";
import type {
  UpdateConversationBody,
  UpdateConversationResponse,
} from "./schema/update";
import {
  setConversationSpaceForViewer,
  setConversationSpaceRootForViewer,
} from "./space";

/**
 * Apply each field that the body sets to one Conversation, in the order
 * title, Space, Delivery. Each change checks the viewer's access itself.
 * The first change that fails stops the request, and the changes before it
 * stay.
 */
export async function updateConversation(
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  viewer: User,
  conversationId: string,
  body: UpdateConversationBody,
): Promise<UpdateConversationResponse> {
  const response: UpdateConversationResponse = {};
  if (body.title !== undefined) {
    const renamed = await renameConversation(app, viewer, conversationId, {
      title: body.title,
    });
    response.title = renamed.title;
  }
  if (body.spaceId !== undefined) {
    const moved = await setConversationSpaceForViewer(
      app,
      viewer,
      conversationId,
      { spaceId: body.spaceId },
    );
    response.space = moved.space;
  } else if (body.spaceRoot !== undefined) {
    const rooted = await setConversationSpaceRootForViewer(
      app,
      viewer,
      conversationId,
      { spaceRoot: body.spaceRoot, name: body.spaceName },
    );
    response.space = rooted.space;
  }
  if (body.deliveryPaused !== undefined) {
    const delivery = await setConversationDeliveryForViewer(
      app,
      viewer,
      conversationId,
      { paused: body.deliveryPaused },
    );
    response.deliveryPaused = delivery.paused;
  }
  return response;
}
