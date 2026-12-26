import type { BaseContext } from "@/base-context";
import type { CoreRegistration } from "@/chat/core-hooks/core-registration";
import type { ThreadsContext } from "@/threads/context";
import { historyDistillation } from "./observe";
import { DISTILLATION_REGISTRATION_NAME } from "./segments";

export function distillationRegistration(
  app: Pick<BaseContext, "config" | "sql"> & Pick<ThreadsContext, "stores">,
): CoreRegistration {
  return {
    manifest: {
      name: DISTILLATION_REGISTRATION_NAME,
      displayName: "Context distillation",
      description: "Observations that can replace older Thread history",
    },
    coreHooks: { distillation: historyDistillation(app) },
  };
}
