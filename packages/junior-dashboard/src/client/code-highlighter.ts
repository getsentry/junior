import {
  createBundledHighlighter,
  createSingletonShorthands,
  guessEmbeddedLanguages,
} from "shiki/core";

import { dashboardCodeLanguages } from "./code-languages";

export const { codeToHtml } = createSingletonShorthands(
  createBundledHighlighter({
    langs: dashboardCodeLanguages,
    themes: {
      "github-dark": () => import("shiki/themes/github-dark.mjs"),
      "github-light": () => import("shiki/themes/github-light.mjs"),
    },
    engine: async () => {
      const { createOnigurumaEngine } = await import("shiki/engine/oniguruma");
      return createOnigurumaEngine(import("shiki/wasm"));
    },
  }),
  { guessEmbeddedLanguages },
);
