import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import {
  encodeObjectImageRef,
  type LiveAnnotation,
} from "@sentry/junior-plugin-api";
import type * as z from "zod";
import type { objectPreviewImageSchema } from "./schema/preview-image";
import { imagePath } from "./ids";

const MAX_PREVIEW_IMAGES = 4;

type ObjectPreviewImage = z.output<typeof objectPreviewImageSchema>;

export function objectPreviewImages(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "plugins">,
  annotation: LiveAnnotation,
): ObjectPreviewImage[] | undefined {
  if (annotation.kind !== "object") return undefined;
  const urls =
    annotation.facts?.type === "code_change"
      ? annotation.facts.previewImageUrls
      : undefined;
  if (
    !urls ||
    !app.plugins.some(
      (plugin) => plugin.manifest.name === annotation.plugin && plugin.images,
    )
  ) {
    return undefined;
  }
  return urls.slice(0, MAX_PREVIEW_IMAGES).map((url) => {
    const image = {
      ref: encodeObjectImageRef({ key: annotation.key, url }),
      source: annotation.plugin,
    };
    const small = imagePath(app, image, 320);
    return {
      src: small,
      srcSet: `${small} 1x, ${imagePath(app, image, 640)} 2x`,
    };
  });
}
