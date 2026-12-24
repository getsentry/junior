import type { Attachment } from "chat";

export function getSlackFileId(attachment: Attachment): string | undefined {
  const metadataId = attachment.fetchMetadata?.["fileId"];
  if (metadataId) return metadataId;
  const match = (
    attachment.url ??
    attachment.fetchMetadata?.["url"] ??
    ""
  ).match(/(?:^|[-/])(F[A-Z0-9]+)(?:[-/]|$)/);
  return match?.[1];
}
