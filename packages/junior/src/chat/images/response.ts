import type { ServedImage } from "@/chat/images/read";

const VERSIONED_CACHE_CONTROL = "private, max-age=31536000, immutable";
const UNVERSIONED_CACHE_CONTROL = "private, max-age=86400";

export function imageResponse(
  served: ServedImage,
  versioned: boolean,
): Response {
  return new Response(Buffer.from(served.data, "base64"), {
    headers: {
      "cache-control": versioned
        ? VERSIONED_CACHE_CONTROL
        : UNVERSIONED_CACHE_CONTROL,
      "content-security-policy": "default-src 'none'; sandbox",
      "content-type": served.contentType,
      vary: "Authorization, Cookie",
      "x-content-type-options": "nosniff",
    },
  });
}
