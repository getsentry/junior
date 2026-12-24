import { createHmac, timingSafeEqual } from "node:crypto";
import * as z from "zod";
import type { BaseContext } from "@/base-context";

const IMAGE_ID_CONTEXT = "junior-image-id";

export const IMAGE_WIDTHS = [64, 128, 320, 640, 1280] as const;

export type ImageWidth = (typeof IMAGE_WIDTHS)[number];

const imageIdPayloadSchema = z
  .object({ ref: z.string().min(1), source: z.string().min(1) })
  .strict();

export type ImageRef = z.infer<typeof imageIdPayloadSchema>;

function signature(app: Pick<BaseContext, "config">, payload: string): string {
  const secret = app.config.secrets.juniorSecret;
  if (!secret) throw new Error("Cannot sign image ids without JUNIOR_SECRET");
  return createHmac("sha256", secret)
    .update(`${IMAGE_ID_CONTEXT}:${payload}`)
    .digest("base64url");
}

export function encodeImageId(
  app: Pick<BaseContext, "config">,
  image: ImageRef,
): string {
  const payload = Buffer.from(
    JSON.stringify({ ref: image.ref, source: image.source }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${signature(app, payload)}`;
}

export function decodeImageId(
  app: Pick<BaseContext, "config">,
  id: string,
): ImageRef | undefined {
  const [payload, actual, extra] = id.split(".");
  if (!payload || !actual || extra !== undefined) return undefined;
  const expected = Buffer.from(signature(app, payload));
  const given = Buffer.from(actual);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return undefined;
  }
  try {
    const parsed = imageIdPayloadSchema.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function imagePath(
  app: Pick<BaseContext, "config">,
  image: ImageRef,
  width: ImageWidth,
  version?: string,
): string {
  const query = new URLSearchParams({ w: String(width) });
  if (version) query.set("v", version);
  return `/api/images/${encodeImageId(app, image)}?${query}`;
}
