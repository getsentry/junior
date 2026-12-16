import type { ImageFetch } from "@sentry/junior-plugin-api";
import { detectImageMediaType } from "@/chat/attachments/media";
import { guardedFetch } from "@/net/guarded-fetch";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 5_000;

export type ImageRequest = ImageFetch & { hosts?: readonly string[] };

export type FetchedImage =
  | { bytes: Buffer; contentType: string }
  | { failure: string };

export async function fetchImage(image: ImageRequest): Promise<FetchedImage> {
  const { location, ...request } = image;
  const url = location ? await location() : request.url;
  if (!url) return { failure: "not_found" };
  const fetched = await guardedFetch({
    ...(location ? { hosts: request.hosts, url } : request),
    accept: "image/*",
    maxBytes: MAX_IMAGE_BYTES,
    timeoutMs: FETCH_TIMEOUT_MS,
  });
  if ("failure" in fetched) return fetched;
  const contentType = detectImageMediaType(fetched.bytes);
  return contentType
    ? { bytes: fetched.bytes, contentType }
    : { failure: "not_an_image" };
}
