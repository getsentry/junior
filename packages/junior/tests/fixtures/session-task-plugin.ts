// A plugin with one session task, which records each completed run that it
// loads, so a test can see which Turns ran their session tasks.
import {
  defineJuniorPlugin,
  type PluginRunContext,
} from "@sentry/junior-plugin-api";

/** Create the plugin and the runs that its session task loaded. */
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
