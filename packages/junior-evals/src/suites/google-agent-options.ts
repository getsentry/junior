import { defineJuniorPlugins, type JuniorAppOptions } from "@sentry/junior";
import { googlePlugin } from "@sentry/junior-google";

export default {
  plugins: defineJuniorPlugins([googlePlugin()]),
} satisfies JuniorAppOptions;
