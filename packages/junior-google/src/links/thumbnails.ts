import type { PluginImageSource } from "@sentry/junior-plugin-api";
import { readGoogleConfig } from "../config";
import { readGoogleAccessToken } from "../credentials";
import { readViewerFile, thumbnailFileLink } from "./files";

const THUMBNAIL_HOST_SUFFIX = ".googleusercontent.com";
const THUMBNAIL_SIZE = "=s640";

export const googleImages: PluginImageSource = {
  async resolve(ctx, ref) {
    const config = readGoogleConfig();
    const link = thumbnailFileLink(ref);
    if (!config || !link) return undefined;
    const file = await readViewerFile(ctx, link, config.allowedDomains);
    const thumbnail = file?.thumbnailLink && URL.parse(file.thumbnailLink);
    if (
      !thumbnail ||
      thumbnail.protocol !== "https:" ||
      !thumbnail.hostname.endsWith(THUMBNAIL_HOST_SUFFIX)
    ) {
      return undefined;
    }
    const accessToken = await readGoogleAccessToken(ctx, config);
    if (!accessToken) return undefined;
    return {
      headers: { authorization: `Bearer ${accessToken}` },
      url: thumbnail.href.replace(/=s\d+$/, THUMBNAIL_SIZE),
    };
  },
};
