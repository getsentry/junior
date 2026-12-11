import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { setThreadDeliveryForViewer } from "./delivery";
import { renameThread } from "./rename";
import type { UpdateThreadBody, UpdateThreadResponse } from "./schema/update";
import { setThreadSpaceForViewer, setThreadSpaceRootForViewer } from "./space";

/**
 * Apply each field that the body sets to one Conversation, in the order
 * title, Space, Delivery. Each change checks the viewer's access itself.
 * The first change that fails stops the request, and the changes before it
 * stay.
 */
export async function updateThread(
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
  body: UpdateThreadBody,
): Promise<UpdateThreadResponse> {
  const response: UpdateThreadResponse = {};
  if (body.title !== undefined) {
    const renamed = await renameThread(app, viewer, conversationId, {
      title: body.title,
    });
    response.title = renamed.title;
  }
  if (body.spaceId !== undefined) {
    const moved = await setThreadSpaceForViewer(app, viewer, conversationId, {
      spaceId: body.spaceId,
    });
    response.space = moved.space;
  } else if (body.spaceRoot !== undefined) {
    const rooted = await setThreadSpaceRootForViewer(
      app,
      viewer,
      conversationId,
      { spaceRoot: body.spaceRoot, name: body.spaceName },
    );
    response.space = rooted.space;
  }
  if (body.deliveryPaused !== undefined) {
    const delivery = await setThreadDeliveryForViewer(
      app,
      viewer,
      conversationId,
      { paused: body.deliveryPaused },
    );
    response.deliveryPaused = delivery.paused;
  }
  return response;
}
