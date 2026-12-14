import type { Nitro } from "nitro/types";

export function applyRolldownTreeshakeWorkaround(nitro: Nitro): void {
  nitro.options.rolldownConfig = {
    ...nitro.options.rolldownConfig,
    treeshake: {
      ...(nitro.options.rolldownConfig?.treeshake as Record<string, unknown>),
      moduleSideEffects: true,
    },
  };
}
