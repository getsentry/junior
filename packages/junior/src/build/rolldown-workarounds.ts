import type { Nitro } from "nitro/types";

/*
 * TODO(dcramer): Remove this override when a production build shows that pi-ai
 * providers register without it. nitrojs/nitro#4164 removed the allowlist, and
 * every Nitro version that Junior supports includes that fix.
 */
export function applyRolldownTreeshakeWorkaround(nitro: Nitro): void {
  nitro.options.rolldownConfig = {
    ...nitro.options.rolldownConfig,
    treeshake: {
      ...(nitro.options.rolldownConfig?.treeshake as Record<string, unknown>),
      moduleSideEffects: true,
    },
  };
}
