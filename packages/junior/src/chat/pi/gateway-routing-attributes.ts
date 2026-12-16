import * as z from "zod";

const providerAttemptSchema = z.object({
  success: z.boolean().optional(),
  credentialType: z.string().optional(),
  inferenceEndpoint: z.object({ geoRegion: z.string().optional() }).optional(),
});

const routingSchema = z.object({
  finalProvider: z.string().optional(),
  totalProviderAttemptCount: z.number().optional(),
  clientSessionIdSource: z.string().optional(),
  affinity: z
    .object({
      pinned: z.boolean().optional(),
      pinnedProvider: z.string().optional(),
      outcome: z.string().optional(),
    })
    .optional(),
  modelAttempts: z
    .array(
      z.object({
        providerAttempts: z.array(providerAttemptSchema).optional(),
      }),
    )
    .optional(),
});

const messageDeltaSchema = z.object({
  type: z.literal("message_delta"),
  provider_metadata: z.object({
    gateway: z.object({ routing: routingSchema }),
  }),
});

function routingOf(event: unknown) {
  return messageDeltaSchema.safeParse(event).data?.provider_metadata.gateway
    .routing;
}

export function gatewayFinalProvider(event: unknown): string | undefined {
  return routingOf(event)?.finalProvider;
}

export function gatewayRoutingAttributes(
  event: unknown,
): Record<string, string | number | boolean> | undefined {
  const routing = routingOf(event);
  if (!routing) {
    return undefined;
  }
  const served = routing.modelAttempts
    ?.flatMap((attempt) => attempt.providerAttempts ?? [])
    .find((attempt) => attempt.success === true);
  const attributes: Record<string, string | number | boolean> = {};
  const set = (key: string, value: string | number | boolean | undefined) => {
    if (value !== undefined) {
      attributes[`app.ai.gateway.${key}`] = value;
    }
  };
  set("provider", routing.finalProvider);
  set("credential_type", served?.credentialType);
  set("region", served?.inferenceEndpoint?.geoRegion);
  set("provider_attempts", routing.totalProviderAttemptCount);
  set("session_id_source", routing.clientSessionIdSource);
  set("affinity.pinned", routing.affinity?.pinned);
  set("affinity.pinned_provider", routing.affinity?.pinnedProvider);
  set("affinity.outcome", routing.affinity?.outcome);
  return attributes;
}
