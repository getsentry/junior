import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { setThreadDeliveryForViewer } from "@/threads/actions/delivery";
import { renameThread } from "@/threads/rename";
import type {
  UpdateThreadBody,
  UpdateThreadResponse,
} from "@/threads/schema/update";
import { setThreadSpaceForViewer } from "@/threads/space";

export async function updateThread(
  app: Pick<
    AppContext,
    | "config"
    | "coreRegistrations"
    | "plugins"
    | "slackAdapter"
    | "sql"
    | "state"
    | "stores"
  >,
  viewer: User,
  threadId: string,
  body: UpdateThreadBody,
): Promise<UpdateThreadResponse> {
  const response: UpdateThreadResponse = {};
  if (body.title !== undefined) {
    const renamed = await renameThread(app, viewer, threadId, {
      title: body.title,
    });
    response.title = renamed.title;
  }
  if (body.spaceId !== undefined) {
    const moved = await setThreadSpaceForViewer(app, viewer, threadId, {
      spaceId: body.spaceId,
    });
    response.space = moved.space;
  }
  if (body.deliveryPaused !== undefined) {
    const delivery = await setThreadDeliveryForViewer(app, viewer, threadId, {
      paused: body.deliveryPaused,
    });
    response.deliveryPaused = delivery.paused;
  }
  return response;
}
