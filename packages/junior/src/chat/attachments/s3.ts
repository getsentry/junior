import { AwsClient } from "aws4fetch";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { rangeHeader, type AttachmentStorage } from "./storage";
import { mapBounded } from "@/fan-out";
import type { S3StorageConfig } from "@/config";

const S3_DELETE_CONCURRENCY = 8;

function objectUrl(config: S3StorageConfig, key: string): string {
  const endpoint = config.endpoint.replace(/\/+$/, "");
  const segments = key.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new Error("S3 object keys cannot contain . or .. path segments");
  }
  const path = segments.map(encodeURIComponent).join("/");
  return `${endpoint}/${encodeURIComponent(config.bucket)}/${path}`;
}

async function drain(response: Response): Promise<void> {
  await response.arrayBuffer();
}

async function expectOk(response: Response, operation: string): Promise<void> {
  await drain(response);
  if (!response.ok) {
    throw new Error(`S3 ${operation} failed with status ${response.status}`);
  }
}

function expiresInSeconds(expiresAtMs: number): string {
  return String(Math.max(1, Math.ceil((expiresAtMs - Date.now()) / 1000)));
}

export function createS3AttachmentStorage(
  config: S3StorageConfig,
): AttachmentStorage {
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    region: config.region,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
  });
  const writeClient = new AwsClient({
    accessKeyId: config.accessKeyId,
    region: config.region,
    retries: 0,
    secretAccessKey: config.secretAccessKey,
    service: "s3",
  });
  return {
    provider: "s3",
    async put(input) {
      const response = await writeClient.fetch(objectUrl(config, input.key), {
        body: input.body,
        headers: {
          "content-length": String(input.bytes),
          "content-type": input.contentType,
          "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
        },
        method: "PUT",
      });
      await expectOk(response, "put");
    },
    async createUploadTarget(input) {
      const url = new URL(objectUrl(config, input.key));
      url.searchParams.set(
        "X-Amz-Expires",
        expiresInSeconds(input.expiresAtMs),
      );
      const browserHeaders = {
        "content-type": input.contentType,
        "if-none-match": "*",
      };
      const signed = await client.sign(url.toString(), {
        aws: { allHeaders: true, signQuery: true },
        headers: { ...browserHeaders, "content-length": String(input.bytes) },
        method: "PUT",
      });
      return {
        headers: browserHeaders,
        method: "PUT",
        url: signed.url,
      };
    },
    async createDownloadUrl(input) {
      const url = new URL(objectUrl(config, input.key));
      url.searchParams.set(
        "X-Amz-Expires",
        expiresInSeconds(input.expiresAtMs),
      );
      const signed = await client.sign(url.toString(), {
        aws: { signQuery: true },
        method: "GET",
      });
      return signed.url;
    },
    async get(key, range) {
      const response = await client.fetch(
        objectUrl(config, key),
        range ? { headers: { range: rangeHeader(range) } } : undefined,
      );
      if (response.status === 404) {
        await drain(response);
        return null;
      }
      if (!response.ok) {
        await expectOk(response, "get");
      }
      if (range && response.status !== 206) {
        await drain(response);
        throw new Error(
          `S3 get ignored the byte range with status ${response.status}`,
        );
      }
      return response.body;
    },
    async delete(keys) {
      await mapBounded(
        keys,
        async (key) => {
          const response = await client.fetch(objectUrl(config, key), {
            method: "DELETE",
          });
          if (response.status === 404) {
            await drain(response);
            return;
          }
          await expectOk(response, "delete");
        },
        S3_DELETE_CONCURRENCY,
      );
    },
  };
}
