import {
  defineJuniorPlugin,
  type PluginRunContext,
} from "@sentry/junior-plugin-api";

export function sessionTaskPlugin() {
  const runs: PluginRunContext[] = [];
  const plugin = defineJuniorPlugin({
    manifest: {
      name: "session-demo",
      displayName: "Session Demo",
      description: "Records completed runs.",
    },
    tasks: {
      recordRun: {
        async run(ctx) {
          runs.push(await ctx.run.load());
        },
      },
    },
  });
  return { plugin, runs };
}
