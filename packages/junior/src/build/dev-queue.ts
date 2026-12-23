import type { Nitro } from "nitro/types";
import { toOptionalTrimmed } from "@/config/optional-string";
import { startLocalVercelQueueServer } from "@/chat/queue/local-server";
import { queueCallbackRoutes } from "@/build/queue-routes";
import type { Env } from "@/config/fields";

export function devQueueConsumers(appUrl: string, env: Env) {
  return queueCallbackRoutes(env).map(({ route, topic }) => ({
    consumerGroup: route.replace(/^\//, "").replaceAll(/[^A-Za-z0-9_-]/g, "_"),
    topic,
    url: new URL(route, appUrl).href,
  }));
}

export async function startDevQueue(nitro: Nitro): Promise<void> {
  if (toOptionalTrimmed(process.env["JUNIOR_QUEUE_API_URL"])) {
    return;
  }
  const port =
    nitro.options.devServer.port ?? (process.env["PORT"]?.trim() || 3000);
  const appUrl = `http://localhost:${port}`;
  const server = await startLocalVercelQueueServer({
    consumers: devQueueConsumers(appUrl, process.env),
  });
  process.env["JUNIOR_QUEUE_API_URL"] = server.url.href;
  nitro.logger.info(`Local Vercel Queues server: ${server.url.href}`);
  nitro.hooks.hook("close", async () => {
    delete process.env["JUNIOR_QUEUE_API_URL"];
    await server.close();
  });
}
