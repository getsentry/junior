import type { AppContext } from "@/app/context-types";
import type { PluginPublicImages } from "@sentry/junior-plugin-api";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { publishImage, unpublishImage } from "@/chat/files/store";

/**
 * Give plugin tools the conversation's public images.
 *
 * Returns undefined when the install has no storage or public base URL, so a
 * plugin tool can refuse instead of guessing at a link.
 */
export function createPluginPublicImages(
  app: Pick<AppContext, "config" | "sql">,
  storage: AttachmentStorage | undefined,
  threadId: string,
): PluginPublicImages | undefined {
  const publicBaseUrl = app.config.deployment.baseUrl;
  if (!storage || !publicBaseUrl) return undefined;
  return {
    async publishImage({ body, expiresInMs }) {
      const image = await publishImage({
        body: Buffer.from(body),
        conversationId: threadId,
        db: app.sql,
        ...(expiresInMs === undefined
          ? undefined
          : { expiresAt: new Date(Date.now() + expiresInMs) }),
        publicBaseUrl,
        storage,
      });
      return {
        url: image.url,
        ...(image.expiresAt
          ? { expiresAt: image.expiresAt.toISOString() }
          : undefined),
      };
    },
    async unpublishImage(url) {
      await unpublishImage({
        conversationId: threadId,
        db: app.sql,
        ref: url,
      });
    },
  };
}
