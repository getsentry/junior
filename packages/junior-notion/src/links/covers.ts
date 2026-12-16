import type { PluginImageSource } from "@sentry/junior-plugin-api";
import { isNotionPageId, readSignedCoverUrl, readViewerPage } from "./pages.js";

export const notionCovers: PluginImageSource = {
  async resolve(ctx, ref) {
    if (!isNotionPageId(ref)) return undefined;
    const page = await readViewerPage(ctx, ref);
    const cover = page?.cover;
    if (!page || !cover) return undefined;
    if (cover.type === "external") return { url: cover.url };
    return {
      url: cover.url,
      location: () => readSignedCoverUrl(ctx, page),
    };
  },
};
