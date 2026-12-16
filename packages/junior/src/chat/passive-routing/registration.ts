import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { routeByModel } from "./policy";
import { routeByRules } from "./rules";

export const PASSIVE_ROUTING_REGISTRATION_NAME = "passive-routing";

export function passiveRoutingRegistration(): PluginRegistration {
  return {
    manifest: {
      name: PASSIVE_ROUTING_REGISTRATION_NAME,
      displayName: "Passive routing",
      description: "Decides whether the assistant replies to a thread message",
    },
    hooks: {
      routeInboundMessage: async (ctx) =>
        routeByRules(ctx) ?? (await routeByModel(ctx)),
    },
  };
}
