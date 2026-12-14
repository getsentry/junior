/**
 * The default `createApp()` options of the artifacts suite. The GitHub
 * plugin is there because an artifact's source lives in a git repository.
 */
import { defineJuniorPlugins, type JuniorAppOptions } from "@sentry/junior";
import { githubPlugin } from "@sentry/junior-github";

export default {
  plugins: defineJuniorPlugins([githubPlugin()]),
} satisfies JuniorAppOptions;
