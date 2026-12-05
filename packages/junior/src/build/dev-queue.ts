import type { Nitro } from "nitro/types";
import { toOptionalTrimmed } from "@/chat/optional-string";
import { startLocalVercelQueueServer } from "@/chat/queue/local-server";
import { queueCallbackRoutes } from "@/build/queue-routes";
import type { Env } from "@/config/fields";

/**
 * The dev server's queue consumers. As on Vercel, each route of a topic is
 * its own consumer group, named for its route. `env` is the dev server's env.
 */
export function devQueueConsumers(appUrl: string, env: Env) {
  return queueCallbackRoutes(env).map(({ route, topic }) => ({
    consumerGroup: route.replace(/^\//, "").replaceAll(/[^A-Za-z0-9_-]/g, "_"),
    topic,
    url: new URL(route, appUrl).href,
  }));
}

/**
 * Start a local Vercel Queues server for `nitro dev`, and point the app's
 * `vercel` queue provider at it. The server pushes each message to its
 * callback route on the dev server, as Vercel does in production.
 *
 * Nitro runs modules in its main process, which outlives each reload of the
 * app worker, so queued messages survive an app reload. A Nitro restart
 * loses them. Does nothing when `JUNIOR_QUEUE_API_URL` names another
 * server.
 */
export async function startDevQueue(nitro: Nitro): Promise<void> {
  if (toOptionalTrimmed(process.env["JUNIOR_QUEUE_API_URL"])) {
    return;
  }
  // The port that Nitro's dev server listens on, unless `nitro dev --port`
  // overrides it.
  const port =
    nitro.options.devServer.port ?? (process.env["PORT"]?.trim() || 3000);
  const appUrl = `http://localhost:${port}`;
  const server = await startLocalVercelQueueServer({
    consumers: devQueueConsumers(appUrl, process.env),
  });
  // Each app worker copies `process.env` when it starts.
  process.env["JUNIOR_QUEUE_API_URL"] = server.url.href;
  nitro.logger.info(`Local Vercel Queues server: ${server.url.href}`);
  // A change to the Nitro config closes this instance and runs modules again.
  nitro.hooks.hook("close", async () => {
    delete process.env["JUNIOR_QUEUE_API_URL"];
    await server.close();
  });
}
