import { type AppContext } from "@/app/context";
import type { User } from "@sentry/junior-plugin-api";
import { resolveObjectLinks } from "@/chat/object-cards/resolve";
import { objectLinksReportSchema } from "@/api/schema";
import { mswServer } from "../msw/server";

export async function readLiveCards(
  app: AppContext,
  viewer: User,
  urls: readonly string[],
) {
  const body = JSON.stringify({
    objects: await resolveObjectLinks(app, viewer, urls),
  });
  return {
    body,
    objects: objectLinksReportSchema.parse(JSON.parse(body)).objects,
  };
}

export function recordOutboundRequests() {
  const urls: string[] = [];
  const listener = ({ request }: { request: Request }) => {
    const { hostname } = new URL(request.url);
    if (hostname !== "localhost" && hostname !== "127.0.0.1") {
      urls.push(request.url);
    }
  };
  mswServer.events.on("request:start", listener);
  return {
    urls,
    stop: () => mswServer.events.removeListener("request:start", listener),
  };
}
