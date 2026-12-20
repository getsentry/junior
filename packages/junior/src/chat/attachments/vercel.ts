import { del, get, issueSignedToken, presignUrl, put } from "@vercel/blob";
import * as z from "zod";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { rangeHeader, type AttachmentStorage } from "./storage";

const BLOB_API_VERSION = "12";

const delegationPayloadSchema = z.object({ storeId: z.string().min(1) });

function delegationStoreId(delegationToken: string): string {
  const { storeId } = delegationPayloadSchema.parse(
    JSON.parse(
      Buffer.from(delegationToken.split(".")[0] ?? "", "base64url").toString(),
    ),
  );
  return storeId.replace(/^store_/, "");
}

export function createVercelAttachmentStorage(): AttachmentStorage {
  return {
    provider: "vercel-blob",
    async put(input) {
      await put(input.key, input.body, {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: input.contentType,
      });
    },
    async createUploadTarget(input) {
      const limits = {
        allowedContentTypes: [input.contentType],
        maximumSizeInBytes: input.bytes,
        validUntil: input.expiresAtMs,
      };
      const token = await issueSignedToken({
        ...limits,
        operations: ["put"],
        pathname: input.key,
      });
      const { presignedUrl } = await presignUrl(token, {
        ...limits,
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: false,
        operation: "put",
        pathname: input.key,
      });
      return {
        headers: {
          "x-api-version": BLOB_API_VERSION,
          "x-content-type": input.contentType,
          "x-vercel-blob-access": "private",
          "x-vercel-blob-store-id": delegationStoreId(token.delegationToken),
        },
        method: "PUT",
        url: presignedUrl,
      };
    },
    async createDownloadUrl(input) {
      const token = await issueSignedToken({
        operations: ["get"],
        pathname: input.key,
        validUntil: input.expiresAtMs,
      });
      const { presignedUrl } = await presignUrl(token, {
        access: "private",
        operation: "get",
        pathname: input.key,
        useCache: false,
        validUntil: input.expiresAtMs,
      });
      return presignedUrl;
    },
    async get(key, range) {
      const result = await get(key, {
        access: "private",
        useCache: false,
        ...(range ? { headers: { range: rangeHeader(range) } } : undefined),
      });
      if (result?.statusCode !== 200) return null;
      if (range && !result.headers.get("content-range")) {
        await result.stream.cancel();
        throw new Error("Vercel Blob get ignored the byte range");
      }
      return result.stream;
    },
    async delete(keys) {
      if (keys.length === 0) return;
      await del(keys);
    },
  };
}
