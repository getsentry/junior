import { withSentryConfig as withSentryNitroConfig } from "@sentry/nitro";
import type { Nitro } from "nitro/types";
import { startDevQueue } from "@/build/dev-queue";
import { setupJuniorNitro } from "@/build/nitro-setup";
import { getDeploymentServiceVersion } from "@/deployment";
import type { JuniorPluginSet } from "./plugins";
import type { JuniorDashboardOptions } from "./app";

type SentryNitroConfig = Parameters<typeof withSentryNitroConfig>[0];
type SentryNitroOptions = NonNullable<
  Parameters<typeof withSentryNitroConfig>[1]
>;

/**
 * Sentry's Nitro config wrapper: source map upload and Nitro request hooks.
 * Junior pins `@sentry/nitro` to the same version as its `@sentry/node`. The
 * SDK keeps one client for each version, so this lets the Nitro hooks use the
 * client that `initSentry()` creates. Apps import it from here, not from
 * `@sentry/nitro`.
 *
 * The build release defaults to the release that `initSentry()` reports, so
 * the uploaded source maps and the runtime events use the same release.
 */
export function withSentryConfig(
  config: SentryNitroConfig,
  options: SentryNitroOptions = {},
): SentryNitroConfig {
  return withSentryNitroConfig(config, {
    ...options,
    release: {
      name: getDeploymentServiceVersion(process.env),
      ...options.release,
    },
  });
}

export type JuniorNitroDashboardOptions = JuniorDashboardOptions;

export interface JuniorPluginModuleReference {
  /** Runtime-safe module that exports a `defineJuniorPlugins(...)` set. */
  module: string;
  /** Named export to import from `module`. Defaults to `plugins`. */
  exportName?: string;
}

export type JuniorNitroPluginSource =
  | JuniorPluginModuleReference
  | JuniorPluginSet
  | string;

export interface JuniorNitroOptions {
  /**
   * Name Junior uses for itself, such as its Slack bot username. Defaults to
   * `JUNIOR_BOT_NAME` at build, then `junior`. The build puts it in the
   * system prompt, and the runtime reads the same value.
   */
  botName?: string;
  /**
   * Name that web pages, such as the dashboard and OAuth pages, show for
   * Junior. Defaults to `JUNIOR_BOT_DISPLAY_NAME` at build, then `botName`.
   */
  botDisplayName?: string;
  cwd?: string;
  /** Authenticated dashboard configuration injected for createApp(). */
  dashboard?: JuniorNitroDashboardOptions;
  maxDuration?: number;
  /** Plugin catalog set or runtime-safe plugin module. Direct sets must not include runtime code. */
  plugins?: JuniorNitroPluginSource;
  /**
   * Extra file patterns to copy into the server output for files that the
   * bundler cannot trace (e.g. dynamically imported providers).
   * Each entry is `"<package-name>/<subpath-glob>"`, resolved via Node
   * module resolution. Example: `"@earendil-works/pi-ai/dist/providers/*.js"`
   */
  includeFiles?: string[];
}

// `nitro dev` does not resolve `#junior/config`, so the runtime reads the
// names from env. Each app worker copies `process.env` when it starts.
function shareDevEnv(nitro: Nitro, name: string, value: string): void {
  const previous = process.env[name];
  process.env[name] = value;
  // A change to the Nitro config closes this instance and runs modules again.
  nitro.hooks.hook("close", () => {
    if (previous === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = previous;
    }
  });
}

/** Nitro module that configures deployment wiring and copies app/plugin content into the Vercel build output. */
export function juniorNitro(options: JuniorNitroOptions = {}): {
  nitro: { setup(nitro: unknown): void | Promise<void> };
} {
  return {
    nitro: {
      setup(nitro: Nitro) {
        const { botDisplayName, botName } = setupJuniorNitro(
          nitro,
          options,
          process.env,
        );
        if (!nitro.options.dev) {
          return undefined;
        }
        shareDevEnv(nitro, "JUNIOR_BOT_NAME", botName);
        shareDevEnv(nitro, "JUNIOR_BOT_DISPLAY_NAME", botDisplayName);
        return startDevQueue(nitro);
      },
    },
  };
}
