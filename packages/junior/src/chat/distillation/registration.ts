import type { PluginRegistration } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import {
  DISTILLATION_REGISTRATION_NAME,
  observationsRecordedEvent,
} from "./events";
import { observeCompletedTurn } from "./observe";
import { distillationTurnStartSummary } from "./turn-start";

export function distillationRegistration(
  app: Pick<AppContext, "config" | "sql" | "stores">,
): PluginRegistration {
  return {
    manifest: {
      name: DISTILLATION_REGISTRATION_NAME,
      displayName: "Context distillation",
      description: "Observations that can replace older Thread history",
    },
    threadEvents: [observationsRecordedEvent],
    tasks: {
      observe: {
        everyTurn: true,
        run: (ctx) => observeCompletedTurn(app, ctx),
      },
    },
    hooks: {
      turnStartSummary: (ctx) => distillationTurnStartSummary(app, ctx),
    },
  };
}
