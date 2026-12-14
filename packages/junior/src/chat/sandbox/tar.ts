// Module overview: the small part of the tar format that the sandbox file
// APIs need. `packTar` writes regular files, `tarFileStream` streams one, and
// `unpackFirstFile` reads the first regular file from an archive.

const BLOCK = 512;

/** One regular file to write into a tar archive. */
export interface TarFile {
  /** Path inside the archive, without a leading `/`. */
  path: string;
  content: Uint8Array;
  mode: number;
  uid: number;
  gid: number;
}

function writeString(
  header: Buffer,
  value: string,
  offset: number,
  length: number,
) {
  header.write(value, offset, Math.min(Buffer.byteLength(value), length));
}

function writeOctal(
  header: Buffer,
  value: number,
  offset: number,
  length: number,
) {
  writeString(
    header,
    `${value.toString(8).padStart(length - 1, "0")}\0`,
    offset,
    length,
  );
}

function header(input: {
  name: string;
  size: number;
  mode: number;
  uid: number;
  gid: number;
  type: string;
}): Buffer {
  const block = Buffer.alloc(BLOCK);
  writeString(block, input.name, 0, 100);
  writeOctal(block, input.mode & 0o7777, 100, 8);
  writeOctal(block, input.uid, 108, 8);
  writeOctal(block, input.gid, 116, 8);
  writeOctal(block, input.size, 124, 12);
  writeOctal(block, Math.floor(Date.now() / 1000), 136, 12);
  block.fill(" ", 148, 156);
  writeString(block, input.type, 156, 1);
  writeString(block, "ustar\0", 257, 6);
  writeString(block, "00", 263, 2);
  let checksum = 0;
  for (const byte of block) checksum += byte;
  writeString(block, `${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  return block;
}

function padding(size: number): Buffer {
  const remainder = size % BLOCK;
  return Buffer.alloc(remainder === 0 ? 0 : BLOCK - remainder);
}

/** A PAX record such as `30 path=some/long/name\n`. */
function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(body);
  length += String(length).length;
  if (String(length).length !== String(length - 1).length) length += 1;
  return Buffer.from(`${length}${body}`);
}

/** The headers of one regular file, with a PAX path when it is long. */
function fileHeaders(file: Omit<TarFile, "content">, size: number): Buffer[] {
  if (Buffer.byteLength(file.path) <= 99) {
    return [header({ ...file, name: file.path, size, type: "0" })];
  }
  const pax = paxRecord("path", file.path);
  return [
    header({ ...file, name: "PaxHeader", size: pax.length, type: "x" }),
    pax,
    padding(pax.length),
    header({ ...file, name: file.path.slice(-99), size, type: "0" }),
  ];
}

/** Write regular files into one uncompressed tar archive. */
export function packTar(files: TarFile[]): Buffer {
  const parts: Buffer[] = [];
  for (const file of files) {
    const content = Buffer.from(file.content);
    parts.push(
      ...fileHeaders(file, content.length),
      content,
      padding(content.length),
    );
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

/** One regular file whose content streams into a tar archive. */
export interface TarFileStream extends Omit<TarFile, "content"> {
  /** Exact length of `content`, which the header states up front. */
  bytes: number;
  content: ReadableStream<Uint8Array>;
}

/**
 * Stream one regular file as an uncompressed tar archive. The archive errors
 * when `content` yields more or fewer than `bytes` bytes, so a reader never
 * gets a complete archive with the wrong content.
 */
export function tarFileStream(file: TarFileStream): ReadableStream<Uint8Array> {
  let total = 0;
  return file.content.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      start(controller) {
        for (const part of fileHeaders(file, file.bytes)) {
          controller.enqueue(part);
        }
      },
      transform(chunk, controller) {
        total += chunk.byteLength;
        if (total > file.bytes) {
          throw new Error(
            `The file streamed more than the ${file.bytes} bytes it states.`,
          );
        }
        controller.enqueue(chunk);
      },
      flush(controller) {
        if (total !== file.bytes) {
          throw new Error(
            `The file streamed ${total} bytes, expected ${file.bytes}.`,
          );
        }
        controller.enqueue(
          Buffer.concat([padding(total), Buffer.alloc(BLOCK * 2)]),
        );
      },
    }),
  );
}

function readOctal(block: Buffer, offset: number, length: number): number {
  const text = block
    .subarray(offset, offset + length)
    .toString("ascii")
    .replace(/\0.*$/s, "")
    .trim();
  return text ? Number.parseInt(text, 8) : 0;
}

/** Return the content of the first regular file in a tar archive. */
export function unpackFirstFile(archive: Buffer): Buffer | null {
  let offset = 0;
  while (offset + BLOCK <= archive.length) {
    const block = archive.subarray(offset, offset + BLOCK);
    if (block.every((byte) => byte === 0)) return null;
    const size = readOctal(block, 124, 12);
    const type = String.fromCharCode(block[156] ?? 0);
    const start = offset + BLOCK;
    if (type === "0" || type === "\0") {
      return archive.subarray(start, start + size);
    }
    offset = start + size + padding(size).length;
  }
  return null;
}
