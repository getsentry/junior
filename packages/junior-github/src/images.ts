import {
  decodeObjectImageRef,
  type ImageFetch,
  type PluginImageSource,
} from "@sentry/junior-plugin-api";
import { githubImageKind } from "./object-facts.js";
import { viewerCanSeeRepository } from "./repository-access.js";
import { githubAttachmentLocation } from "./tool-support/github-api.js";

const OBJECT_KEY = /^([\w.-]+)\/([\w.-]+)#\d+$/;

export const githubImageSource: PluginImageSource = {
  async resolve(ctx, ref): Promise<ImageFetch | undefined> {
    const image = decodeObjectImageRef(ref);
    const key = image && OBJECT_KEY.exec(image.key);
    if (!image || !key || !URL.canParse(image.url)) return undefined;
    const kind = githubImageKind(new URL(image.url));
    if (!kind) return undefined;
    const repository = { name: key[2]!, owner: key[1]! };
    if (!(await viewerCanSeeRepository(ctx, repository))) return undefined;
    return kind === "public_image"
      ? { url: image.url }
      : {
          url: image.url,
          location: () => githubAttachmentLocation(ctx.egress, image.url),
        };
  },
};
