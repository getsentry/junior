import { createHash } from "node:crypto";
import * as z from "zod";
import { slackExternalRefIdSchema } from "./work-object";

const KEY_DIGEST_LENGTH = 22;

const legacyRefSchema = z.tuple([
  z.string().min(1),
  z.string().min(1),
  z.string().min(1),
]);

function decodeLegacyAnnotationRef(id: string) {
  try {
    return legacyRefSchema.safeParse(
      JSON.parse(Buffer.from(id, "base64url").toString("utf8")),
    ).data;
  } catch {
    return undefined;
  }
}

export function annotationKeyDigest(plugin: string, key: string): string {
  return createHash("sha256")
    .update(JSON.stringify([plugin, key]))
    .digest("base64url")
    .slice(0, KEY_DIGEST_LENGTH);
}

export function encodeAnnotationRef(
  conversationId: string,
  plugin: string,
  key: string,
): string | null {
  const id =
    annotationKeyDigest(plugin, key) +
    Buffer.from(conversationId, "utf8").toString("base64url");
  return slackExternalRefIdSchema.safeParse(id).success ? id : null;
}

export function decodeAnnotationRef(
  id: string,
): { conversationId: string; keyDigest: string } | null {
  const legacy = decodeLegacyAnnotationRef(id);
  if (legacy) {
    const [conversationId, plugin, key] = legacy;
    return { conversationId, keyDigest: annotationKeyDigest(plugin, key) };
  }
  const keyDigest = id.slice(0, KEY_DIGEST_LENGTH);
  const encoded = id.slice(KEY_DIGEST_LENGTH);
  const conversationId = Buffer.from(encoded, "base64url").toString("utf8");
  if (
    !conversationId ||
    Buffer.from(conversationId, "utf8").toString("base64url") !== encoded
  ) {
    return null;
  }
  return { conversationId, keyDigest };
}
