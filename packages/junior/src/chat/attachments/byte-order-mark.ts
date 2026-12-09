// Slack serves a text file that starts with a UTF-8 byte-order mark without
// the mark, but declares the size with it. The attachment store accepts only
// that exact gap.

const UTF8_BOM = [0xef, 0xbb, 0xbf];
const TEXT_MEDIA_TYPE = /^(text\/|application\/(csv|json|xml)$)/;

/** Bytes of a UTF-8 byte-order mark. */
export const UTF8_BOM_LENGTH = UTF8_BOM.length;

/**
 * A text body without the byte-order mark that its declared size counts,
 * which a store that needs the length first, such as S3, refused. The next
 * write uses the length that the body has.
 */
export class AttachmentBomStrippedError extends Error {
  readonly bytes: number;

  constructor(bytes: number, options?: ErrorOptions) {
    super(`Attachment body has no byte-order mark (read ${bytes})`, options);
    this.name = "AttachmentBomStrippedError";
    this.bytes = bytes;
  }
}

/**
 * Whether a whole text body is exactly one byte-order mark shorter than its
 * declared size and does not start with one. `head` is its first bytes.
 */
export function isBomStrippedText(args: {
  bytes: number;
  expected: number;
  head: number[];
  mimeType: string;
}): boolean {
  const mediaType = args.mimeType.split(";")[0]!.trim().toLowerCase();
  return (
    args.bytes === args.expected - UTF8_BOM_LENGTH &&
    TEXT_MEDIA_TYPE.test(mediaType) &&
    !UTF8_BOM.every((byte, index) => args.head[index] === byte)
  );
}
