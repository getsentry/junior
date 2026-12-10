import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  publicImageHeaders,
  readPublicImage,
  unpublishedImageHeaders,
} from "@/chat/files/store";
import { logException } from "@/chat/logging";
import type { JuniorSqlDatabase } from "@/db/db";

/** Serve one content-addressed public image without authentication. */
export async function publicImageGET(args: {
  db: JuniorSqlDatabase;
  filename: string;
  storage: Pick<AttachmentStorage, "get">;
}): Promise<Response> {
  try {
    const image = await readPublicImage({
      db: args.db,
      filename: args.filename,
      storage: args.storage,
    });
    if (!image) {
      return new Response("Not Found", {
        headers: unpublishedImageHeaders(),
        status: 404,
      });
    }

    return new Response(image.body, {
      headers: publicImageHeaders(image.contentType, image.expiresAt),
    });
  } catch (error) {
    logException(error, "public_image.get.failed");
    return new Response("Internal Server Error", { status: 500 });
  }
}
