import type { ImageContent } from "@earendil-works/pi-ai";

interface ImageDimensions {
  width: number;
  height: number;
}

const HEADER_BASE64_CHARS = 64 * 1024;

type HeaderReader = (bytes: Buffer) => ImageDimensions | undefined;

const READERS: Record<string, HeaderReader> = {
  "image/png": readPng,
  "image/jpeg": readJpeg,
  "image/gif": readGif,
  "image/webp": readWebp,
};

export function readImageDimensions(
  image: ImageContent,
): ImageDimensions | undefined {
  const read = READERS[image.mimeType.toLowerCase()];
  if (!read) return undefined;
  const prefix = Buffer.from(
    image.data.slice(0, HEADER_BASE64_CHARS),
    "base64",
  );
  const canReadMore =
    read === readJpeg && image.data.length > HEADER_BASE64_CHARS;
  const dimensions =
    read(prefix) ??
    (canReadMore ? read(Buffer.from(image.data, "base64")) : undefined);
  return dimensions && dimensions.width > 0 && dimensions.height > 0
    ? dimensions
    : undefined;
}

function hasAscii(bytes: Buffer, offset: number, text: string): boolean {
  return bytes.toString("latin1", offset, offset + text.length) === text;
}

function readPng(bytes: Buffer): ImageDimensions | undefined {
  if (bytes.length < 24) return undefined;
  if (bytes.readUInt32BE(0) !== 0x89504e47 || !hasAscii(bytes, 12, "IHDR")) {
    return undefined;
  }
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

function readGif(bytes: Buffer): ImageDimensions | undefined {
  if (bytes.length < 10) return undefined;
  if (!hasAscii(bytes, 0, "GIF87a") && !hasAscii(bytes, 0, "GIF89a")) {
    return undefined;
  }
  return { width: bytes.readUInt16LE(6), height: bytes.readUInt16LE(8) };
}

function readJpeg(bytes: Buffer): ImageDimensions | undefined {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    return undefined;
  }
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return undefined;
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    const isFrame =
      marker >= 0xc0 &&
      marker <= 0xcf &&
      marker !== 0xc4 &&
      marker !== 0xc8 &&
      marker !== 0xcc;
    if (isFrame) {
      if (offset + 9 > bytes.length) return undefined;
      return {
        height: bytes.readUInt16BE(offset + 5),
        width: bytes.readUInt16BE(offset + 7),
      };
    }
    if (length < 2) return undefined;
    offset += 2 + length;
  }
  return undefined;
}

function readWebp(bytes: Buffer): ImageDimensions | undefined {
  if (bytes.length < 30) return undefined;
  if (!hasAscii(bytes, 0, "RIFF") || !hasAscii(bytes, 8, "WEBP")) {
    return undefined;
  }
  if (hasAscii(bytes, 12, "VP8 ")) {
    if (bytes.readUIntBE(23, 3) !== 0x9d012a) return undefined;
    return {
      width: bytes.readUInt16LE(26) & 0x3fff,
      height: bytes.readUInt16LE(28) & 0x3fff,
    };
  }
  if (hasAscii(bytes, 12, "VP8L")) {
    if (bytes[20] !== 0x2f) return undefined;
    const bits = bytes.readUInt32LE(21);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >>> 14) & 0x3fff) + 1,
    };
  }
  if (hasAscii(bytes, 12, "VP8X")) {
    return {
      width: bytes.readUIntLE(24, 3) + 1,
      height: bytes.readUIntLE(27, 3) + 1,
    };
  }
  return undefined;
}
