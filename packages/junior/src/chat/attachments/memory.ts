import type { AttachmentStorage } from "./storage";

export interface MemoryAttachmentStorage extends AttachmentStorage {
  readonly objects: ReadonlyMap<string, Buffer>;
}

export function createMemoryAttachmentStorage(): MemoryAttachmentStorage {
  const objects = new Map<string, Buffer>();
  return {
    objects,
    provider: "memory",
    async put(input) {
      objects.set(
        input.key,
        Buffer.from(await new Response(input.body).arrayBuffer()),
      );
    },
    async get(key, range) {
      const body = objects.get(key);
      if (!body) return null;
      const bytes = range ? body.subarray(range.start, range.end + 1) : body;
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(bytes));
          controller.close();
        },
      });
    },
    async delete(keys) {
      for (const key of keys) objects.delete(key);
    },
  };
}
