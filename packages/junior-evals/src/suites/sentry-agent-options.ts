import { defineJuniorPlugins, type JuniorAppOptions } from "@sentry/junior";
import { sentryPlugin } from "@sentry/junior-sentry";

export default {
  plugins: defineJuniorPlugins([sentryPlugin()]),
} satisfies JuniorAppOptions;
