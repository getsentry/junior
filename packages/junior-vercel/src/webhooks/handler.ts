import { createHmac, timingSafeEqual } from "node:crypto";
import type { PluginRoute, EventPublisher } from "@sentry/junior-plugin-api";
import { normalizeVercelEvents } from "./events.js";

function verifyVercelSignature(
  body: string,
  signature: string,
  secret: string | undefined,
): boolean {
  if (!secret || !/^[0-9a-f]{40}$/i.test(signature)) return false;
  const actual = Buffer.from(signature.toLowerCase());
  const expected = Buffer.from(
    createHmac("sha1", secret).update(body).digest("hex"),
  );
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

export function createVercelWebhookRoute(args: {
  events: EventPublisher;
  webhookSecret(): string | undefined;
}): PluginRoute {
  return {
    method: "POST",
    path: "/api/webhooks/vercel",
    async handler(request) {
      const rawBody = await request.text();
      const signature = request.headers.get("x-vercel-signature") ?? "";
      if (!verifyVercelSignature(rawBody, signature, args.webhookSecret())) {
        return new Response("Unauthorized", { status: 401 });
      }
      const body = parseJson(rawBody);
      if (body === undefined) {
        return new Response("Malformed Vercel webhook", { status: 400 });
      }
      const events = normalizeVercelEvents({ body });
      for (const event of events) {
        // oxlint-disable-next-line no-await-in-loop -- Publish in delivery order, so watchers see events in the order they happened.
        await args.events.publish(event);
      }
      return new Response(events.length ? "Accepted" : "Ignored", {
        status: 202,
      });
    },
  };
}
