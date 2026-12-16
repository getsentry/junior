import { sentryNitro, type SentryNitroOptions } from "@sentry/node/nitro";
import type { Nitro } from "nitro/types";
import { startDevQueue } from "@/build/dev-queue";
import { setupJuniorNitro } from "@/build/nitro-setup";
import { getDeploymentServiceVersion } from "@/deployment";
import type { JuniorPluginSet } from "./plugins";
import type { JuniorDashboardOptions } from "./app";

export type JuniorNitroDashboardOptions = JuniorDashboardOptions;

export interface JuniorPluginModuleReference {
  module: string;
  exportName?: string;
}

export type JuniorNitroPluginSource =
  | JuniorPluginModuleReference
  | JuniorPluginSet
  | string;

export interface JuniorNitroOptions {
  botName?: string;
  botSlackName?: string;
  cwd?: string;
  dashboard?: JuniorNitroDashboardOptions;
  maxDuration?: number;
  plugins?: JuniorNitroPluginSource;
  includeFiles?: string[];
  sentry?: Omit<SentryNitroOptions, "serverConfigFile">;
}

function setupSentryNitro(
  nitro: Nitro,
  options: JuniorNitroOptions["sentry"] = {},
): void {
  sentryNitro({
    ...options,
    serverConfigFile: false,
    release: {
      name: getDeploymentServiceVersion(process.env),
      ...options.release,
    },
  }).setup(nitro);
}

function shareDevEnv(nitro: Nitro, name: string, value: string): void {
  const previous = process.env[name];
  process.env[name] = value;
  nitro.hooks.hook("close", () => {
    if (previous === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = previous;
    }
  });
}

export function juniorNitro(options: JuniorNitroOptions = {}): {
  nitro: { setup(nitro: unknown): void | Promise<void> };
} {
  return {
    nitro: {
      setup(nitro: Nitro) {
        const { botName, botSlackName } = setupJuniorNitro(
          nitro,
          options,
          process.env,
        );
        setupSentryNitro(nitro, options.sentry);
        if (!nitro.options.dev) {
          return undefined;
        }
        shareDevEnv(nitro, "JUNIOR_BOT_NAME", botName);
        shareDevEnv(nitro, "JUNIOR_BOT_SLACK_NAME", botSlackName);
        return startDevQueue(nitro);
      },
    },
  };
}
