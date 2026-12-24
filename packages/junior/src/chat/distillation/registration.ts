import type { BaseContext } from "@/base-context";
import type { CoreRegistration } from "@/chat/core-hooks/core-registration";
import type { ThreadsContext } from "@/threads/context";
import { DISTILLATION_REGISTRATION_NAME, historySummary } from "./observe";

export function distillationRegistration(
  app: Pick<BaseContext, "config" | "sql"> & Pick<ThreadsContext, "stores">,
): CoreRegistration {
  return {
    manifest: {
      name: DISTILLATION_REGISTRATION_NAME,
      displayName: "Context distillation",
      description: "Observations that can replace older Thread history",
    },
    coreHooks: { historySummary: historySummary(app) },
  };
}
