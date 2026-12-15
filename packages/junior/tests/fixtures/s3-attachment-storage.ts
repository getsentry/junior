import { randomUUID } from "node:crypto";
import { AwsClient } from "aws4fetch";
import { onTestFinished, vi } from "vitest";

const S3_ENDPOINT = "http://localhost:7072";
const S3_ACCESS_KEY_ID = "junior";
const S3_SECRET_ACCESS_KEY = "junior-secret";

const client = new AwsClient({
  accessKeyId: S3_ACCESS_KEY_ID,
  region: "us-east-1",
  secretAccessKey: S3_SECRET_ACCESS_KEY,
  service: "s3",
});

async function send(url: string, method: "DELETE" | "GET" | "PUT") {
  const response = await client.fetch(url, { method });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`S3 ${method} ${url} failed: ${response.status} ${body}`);
  }
  return body;
}

export async function useS3AttachmentStorage(): Promise<string> {
  const bucket = `junior-parity-${randomUUID()}`;
  const bucketUrl = `${S3_ENDPOINT}/${bucket}`;
  await send(bucketUrl, "PUT");
  onTestFinished(async () => {
    const listing = await send(bucketUrl, "GET");
    for (const [, key] of listing.matchAll(/<Key>([^<]+)<\/Key>/g)) {
      await send(`${bucketUrl}/${key}`, "DELETE");
    }
    await send(bucketUrl, "DELETE");
  });
  vi.stubEnv("JUNIOR_ATTACHMENT_STORAGE_PROVIDER", "s3");
  vi.stubEnv("JUNIOR_S3_ACCESS_KEY_ID", S3_ACCESS_KEY_ID);
  vi.stubEnv("JUNIOR_S3_BUCKET", bucket);
  vi.stubEnv("JUNIOR_S3_ENDPOINT", S3_ENDPOINT);
  vi.stubEnv("JUNIOR_S3_SECRET_ACCESS_KEY", S3_SECRET_ACCESS_KEY);
  return bucketUrl;
}
