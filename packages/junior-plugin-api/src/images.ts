import * as z from "zod";
import type { PluginContext, User } from "./context";
import type { PluginEgress, PluginViewerMcp } from "./tools";

export interface ImageFetch {
  headers?: Record<string, string>;
  location?: () => Promise<string | undefined>;
  url: string;
}

export interface ImageSourceContext extends PluginContext {
  egress: PluginEgress;
  viewer: User;
  viewerMcp: PluginViewerMcp;
}

export interface PluginImageSource {
  resolve(
    ctx: ImageSourceContext,
    ref: string,
  ): Promise<ImageFetch | undefined>;
}

const objectImageRefSchema = z
  .object({ key: z.string().min(1), url: z.string().min(1) })
  .strict();

export type ObjectImageRef = z.output<typeof objectImageRefSchema>;

export function encodeObjectImageRef(image: ObjectImageRef): string {
  return JSON.stringify({ key: image.key, url: image.url });
}

export function decodeObjectImageRef(ref: string): ObjectImageRef | undefined {
  try {
    const parsed = objectImageRefSchema.safeParse(JSON.parse(ref));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
