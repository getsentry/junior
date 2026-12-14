import { createHash } from "node:crypto";

const MESSAGE_URL_PATTERN = String.raw`https?://[^\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff<>|"'\u0060]+`;
const TRAILING_PUNCTUATION_PATTERN = String.raw`[.,;:!?)\]}*_~]+$`;

const MAX_LINK_BYTES = 2048;

const messageUrlPattern = new RegExp(MESSAGE_URL_PATTERN, "g");
const trailingPunctuation = new RegExp(TRAILING_PUNCTUATION_PATTERN);

export function urlAttachmentId(conversationId: string, url: string): string {
  return createHash("sha256").update(`${conversationId} ${url}`).digest("hex");
}

type MessageLink = {
  conversationId: string;
  createdAt: Date;
  position: number;
  seq: number;
  url: string;
};

type LinkSourceRow = {
  conversationId: string;
  createdAt: Date;
  payload: Record<string, unknown>;
  seq: number;
  type: string;
};

function messageLinks(event: LinkSourceRow): MessageLink[] {
  const { meta, text } = event.payload;
  if (event.type !== "message" || typeof text !== "string") return [];
  const mention =
    meta !== null &&
    typeof meta === "object" &&
    !Array.isArray(meta) &&
    "explicitMention" in meta
      ? meta.explicitMention
      : undefined;
  if (mention === false || mention === "false") return [];
  const links = new Map<string, MessageLink>();
  let position = 0;
  for (const match of text.matchAll(messageUrlPattern)) {
    position += 1;
    const url = match[0].replace(trailingPunctuation, "");
    if (links.has(url) || Buffer.byteLength(url) > MAX_LINK_BYTES) continue;
    links.set(url, {
      conversationId: event.conversationId,
      createdAt: event.createdAt,
      position,
      seq: event.seq,
      url,
    });
  }
  return [...links.values()];
}

export function batchMessageLinks(
  rows: readonly LinkSourceRow[],
  storedMessageSeqs: ReadonlyMap<string, number>,
): { links: MessageLink[]; replacedSeqs: number[] } {
  const seqById = new Map(storedMessageSeqs);
  const linksBySeq = new Map<number, MessageLink[]>();
  const replacedSeqs = new Set<number>();
  for (const row of rows) {
    const { messageId } = row.payload;
    if (row.type === "message") {
      if (typeof messageId === "string" && !seqById.has(messageId)) {
        seqById.set(messageId, row.seq);
      }
      linksBySeq.set(row.seq, messageLinks(row));
      continue;
    }
    if (row.type !== "message_updated" || typeof messageId !== "string") {
      continue;
    }
    const seq = seqById.get(messageId);
    if (seq === undefined) continue;
    if (storedMessageSeqs.get(messageId) === seq) replacedSeqs.add(seq);
    linksBySeq.set(seq, messageLinks({ ...row, seq, type: "message" }));
  }
  return {
    links: [...linksBySeq.values()].flat(),
    replacedSeqs: [...replacedSeqs],
  };
}
