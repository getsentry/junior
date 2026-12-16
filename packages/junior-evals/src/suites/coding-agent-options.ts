import { defineJuniorPlugins, type JuniorAppOptions } from "@sentry/junior";
import { githubPlugin } from "@sentry/junior-github";

export default {
  plugins: defineJuniorPlugins([githubPlugin()]),
} satisfies JuniorAppOptions;
