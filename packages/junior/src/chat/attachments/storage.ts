import type { AttachmentStorageConfig } from "@/config";
import { createMemoryAttachmentStorage } from "./memory";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { createS3AttachmentStorage } from "./s3";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { createVercelAttachmentStorage } from "./vercel";

export interface AttachmentWrite {
  body: ReadableStream<Uint8Array>;
  bytes: number;
  contentType: string;
  key: string;
}

export function bufferBody(data: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
}

export interface ByteRange {
  start: number;
  end: number;
}

export function rangeHeader(range: ByteRange): string {
  return `bytes=${range.start}-${range.end}`;
}

export interface AttachmentUploadRequest {
  bytes: number;
  contentType: string;
  expiresAtMs: number;
  key: string;
}

export interface AttachmentUploadTarget {
  headers: Record<string, string>;
  method: "PUT";
  url: string;
}

export interface AttachmentDownloadRequest {
  expiresAtMs: number;
  key: string;
}

export interface AttachmentStorage {
  readonly provider: string;
  put(input: AttachmentWrite): Promise<void>;
  createUploadTarget?(
    input: AttachmentUploadRequest,
  ): Promise<AttachmentUploadTarget>;
  createDownloadUrl?(input: AttachmentDownloadRequest): Promise<string>;
  get(
    key: string,
    range?: ByteRange,
  ): Promise<ReadableStream<Uint8Array> | null>;
  delete(keys: string[]): Promise<void>;
}

export function createAttachmentStorage(
  config: AttachmentStorageConfig,
): AttachmentStorage {
  switch (config.provider) {
    case "vercel-blob":
      return createVercelAttachmentStorage();
    case "s3":
      return createS3AttachmentStorage(config.s3);
    case "memory":
      return createMemoryAttachmentStorage();
    default:
      throw new Error(
        `Unsupported attachment storage provider: ${String((config as { provider: unknown }).provider)}`,
      );
  }
}
