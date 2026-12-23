import { defineJuniorPlugins, type JuniorAppOptions } from "@sentry/junior";
import { githubPlugin } from "@sentry/junior-github";

export default {
  plugins: defineJuniorPlugins([
    githubPlugin({
      trustedAuthors: ["octo-reviewer", "reviewer", "vercel[bot]"],
    }),
  ]),
} satisfies JuniorAppOptions;
