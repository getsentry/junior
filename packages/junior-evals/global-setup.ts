import {
  readEvalOAuthRefreshTokens,
  resetEvalOAuthMockState,
} from "@junior-tests/msw/handlers/eval-oauth";
import { mswServer } from "@junior-tests/msw/server";
import {
  interceptTestHttp,
  readTestEvalOAuthIdentityRequests,
  resetTestEvalOAuthHttpFixtures,
  resetTestGitHubHttpFixtures,
} from "@sentry/junior-testing/http";
import { resolveAppPaths } from "@/chat/discovery";
import { createSandboxProvider } from "@/chat/sandbox/provider";
import { loadConfig } from "@/config";
import { createAppContext, type AppContext } from "@/app/context";
import { runSnapshotCreate } from "@/cli/snapshot-create";
import { warmSandboxSnapshot } from "./src/snapshot-warmup";
import setupPostgres from "./postgres-global-setup";
import { startEvalEgress } from "./src/eval-egress";
import { installTestClock } from "@sentry/junior-testing/clock";
import { useGlobalDispatcherForFetch } from "./src/proxy-dispatcher";
import type { EvalInvocationContext } from "./src/eval-context";
import { evalGitHubEnv, evalRuntimePlugins } from "./src/eval-plugin-fixtures";
import {
  defineJuniorPlugins,
  pluginCatalogConfigFromPluginSet,
} from "@/plugins";
import { installEvalAiGatewayDispatcher } from "./src/eval-ai-gateway-dispatcher";
import { authSuitePlugins } from "./src/suites/auth-agent-options";

type EvalGlobalProject = Parameters<typeof setupPostgres>[0] & {
  provide(key: "juniorEvalContext", value: EvalInvocationContext): void;
};

/**
 * Set up shared Postgres and public sandbox egress for one eval invocation.
 * `@sentry/roach/vitest` runs before this, so this process already sends
 * its traffic through Roach.
 */
export default async function setup(
  project: EvalGlobalProject,
): Promise<() => Promise<void>> {
  // Global setup runs before case timeouts and result reporting can help.
  process.stdout.write("[evals] Preparing Postgres template\n");
  const teardownPostgres = await setupPostgres(project);
  process.stdout.write("[evals] Postgres template ready\n");
  const restoreAiGatewayDispatcher = installEvalAiGatewayDispatcher();
  let egress: Awaited<ReturnType<typeof startEvalEgress>> | undefined;
  let mswListening = false;
  let appContext: AppContext | undefined;
  const fixtureEnv = {
    ...evalGitHubEnv(),
    SENTRY_CLIENT_ID: "eval-sentry-client-id",
    SENTRY_CLIENT_SECRET: "eval-sentry-client-secret",
    EVAL_OAUTH_CLIENT_ID: "eval-oauth-client-id",
    EVAL_OAUTH_CLIENT_SECRET: "eval-oauth-client-secret",
  };
  const previousEnv = new Map(
    [...Object.keys(fixtureEnv), "JUNIOR_BASE_URL"].map((key) => [
      key,
      process.env[key],
    ]),
  );

  /** Release every invocation-wide resource while preserving all cleanup errors. */
  const cleanup = async () => {
    const errors: unknown[] = [];
    for (const task of [
      async () => await egress?.close(),
      async () => {
        if (mswListening) mswServer.close();
      },
      async () => await appContext?.close(),
      async () => {
        for (const [key, value] of previousEnv) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      },
      teardownPostgres,
      restoreAiGatewayDispatcher,
    ]) {
      try {
        await task();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, "Eval global cleanup failed");
    }
  };

  try {
    const redisUrl = process.env["REDIS_URL"]?.trim();
    const stateKeyPrefix = process.env["JUNIOR_STATE_KEY_PREFIX"]?.trim();
    if (!redisUrl || !stateKeyPrefix) {
      throw new Error(
        "Eval global setup requires REDIS_URL and JUNIOR_STATE_KEY_PREFIX",
      );
    }
    const packages = ["@sentry/junior-github", "@sentry/junior-sentry"];
    const runtimePlugins = evalRuntimePlugins(packages);
    // The egress process adds plugin credentials to sandbox requests, so it
    // needs the plugins of every suite that uses credentials.
    const pluginConfig = pluginCatalogConfigFromPluginSet(
      defineJuniorPlugins([
        ...packages,
        ...runtimePlugins,
        ...authSuitePlugins,
      ]),
    );
    // Config snapshots plugin env, so the egress OAuth broker needs the
    // fixture client credentials before the app exists.
    Object.assign(process.env, fixtureEnv);
    appContext = createAppContext({
      config: loadConfig({ env: process.env }),
      paths: resolveAppPaths(),
      plugins: runtimePlugins,
      pluginConfig,
      sandboxProvider: createSandboxProvider,
    });
    mswServer.listen({ onUnhandledRequest: "bypass" });
    mswListening = true;
    // The Vercel Sandbox client gives `fetch` its own agent.
    useGlobalDispatcherForFetch();
    process.stdout.write("[evals] Starting public egress\n");
    // The worker makes egress tokens, leases, and fixture credentials with
    // the eval clock, and this process checks them. Until the first test
    // sets it, the clock is real, so snapshot warmup below uses real time.
    const evalClock = installTestClock();
    egress = await startEvalEgress({
      app: appContext,
      interceptHttp: interceptTestHttp,
      readFixtureState: () => ({
        evalOAuthIdentityRequests: readTestEvalOAuthIdentityRequests(),
        evalOAuthRefreshTokens: readEvalOAuthRefreshTokens(),
      }),
      resetFixtures: ({ nowMs }) => {
        evalClock.set(nowMs);
        resetEvalOAuthMockState();
        resetTestEvalOAuthHttpFixtures();
        resetTestGitHubHttpFixtures();
      },
      // Vercel signs real OIDC tokens with real times.
      verifyOidc: async (token) => {
        const { verifyVercelSandboxOidcToken } =
          await import("@/chat/sandbox/egress/oidc");
        return await verifyVercelSandboxOidcToken(token, {
          currentDate: new Date(evalClock.realNow()),
        });
      },
    });
    process.stdout.write("[evals] Public egress healthy; warming snapshots\n");
    process.env["JUNIOR_BASE_URL"] = egress.baseUrl;
    for (const packages of [
      [],
      ["@sentry/junior-github"],
      ["@sentry/junior-sentry"],
    ]) {
      await warmSandboxSnapshot(appContext, packages, runSnapshotCreate);
    }
    project.provide("juniorEvalContext", {
      baseUrl: egress.baseUrl,
      controlToken: egress.controlToken,
      controlUrl: egress.controlUrl,
      redisUrl,
      stateKeyPrefix,
      stateUrl: egress.stateUrl,
    });
    process.stdout.write(`[evals] Public egress ready at ${egress.baseUrl}\n`);
    return cleanup;
  } catch (error) {
    // Cleanup can also stall; retain the original setup error first.
    console.error("[evals] Global setup failed; releasing resources", error);
    try {
      await cleanup();
    } catch (cleanupError) {
      // oxlint-disable-next-line eslint/preserve-caught-error -- `errors` keeps both failures; `cause` keeps the setup failure first.
      throw new AggregateError(
        [error, cleanupError],
        "Eval global setup and cleanup failed",
        { cause: error },
      );
    }
    throw error;
  }
}
