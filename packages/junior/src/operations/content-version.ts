import { createHash } from "node:crypto";
import { CONTENT_VERSION_HEADER } from "./schema/response";

export function contentVersion(body: unknown): string {
  const content = JSON.stringify(body, function (key, value: unknown) {
    return this === body && key === "generatedAt" ? undefined : value;
  });
  return createHash("sha256").update(content).digest("base64url");
}

export function contentVersionHeaders(version: string) {
  return {
    "cache-control": "private, no-store",
    [CONTENT_VERSION_HEADER]: version,
  };
}
