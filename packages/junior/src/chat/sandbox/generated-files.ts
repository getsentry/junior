import { mapBounded } from "@/fan-out";
import type { FileUpload } from "chat";
import {
  sandboxGeneratedFilePath,
  type GeneratedFileRef,
} from "@/chat/sandbox/file-uploads";

export interface GeneratedFileWorkspace {
  writeFiles(
    files: Array<{
      content: string | Uint8Array;
      path: string;
    }>,
  ): Promise<void>;
}

async function fileUploadDataToBuffer(
  data: FileUpload["data"],
): Promise<Buffer> {
  if (Buffer.isBuffer(data)) {
    return data;
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data);
  }
  return Buffer.from(await data.arrayBuffer());
}

export async function writeSandboxGeneratedFiles(
  workspace: GeneratedFileWorkspace,
  files: FileUpload[],
): Promise<GeneratedFileRef[]> {
  const generated = await mapBounded(files, async (file) => {
    const content = await fileUploadDataToBuffer(file.data);
    return {
      content,
      ref: {
        bytes: content.byteLength,
        filename: file.filename,
        mime_type: file.mimeType,
        path: sandboxGeneratedFilePath(content, file.filename),
      },
    };
  });

  await workspace.writeFiles(
    generated.map((file) => ({
      content: file.content,
      path: file.ref.path,
    })),
  );

  return generated.map((file) => file.ref);
}
