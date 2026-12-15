import * as z from "zod";
import type { Env } from "@/config/fields";

const ENCRYPTION_KEY_BYTES = 32;
const ENCRYPTION_KEY_ID_PATTERN = /^[A-Za-z0-9._-]{1,32}$/;
const ENCRYPTION_KEY_MATERIAL_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/;
export const ENCRYPTION_KEYS_HINT =
  "Generate a key with: " +
  `node -e "console.log('k1:' + require('node:crypto').randomBytes(32).toString('base64url'))"`;

function isEncryptionKeyMaterial(material: string): boolean {
  return (
    ENCRYPTION_KEY_MATERIAL_PATTERN.test(material) &&
    Buffer.from(material, "base64").length === ENCRYPTION_KEY_BYTES
  );
}

export const encryptionSchema = z
  .strictObject({
    activeKeyId: z.string(),
    keys: z
      .array(
        z.strictObject({
          id: z.string().regex(ENCRYPTION_KEY_ID_PATTERN),
          key: z
            .string()
            .refine(
              isEncryptionKeyMaterial,
              `must be ${ENCRYPTION_KEY_BYTES} bytes in base64`,
            ),
        }),
      )
      .min(1),
  })
  .refine(
    ({ keys }) => new Set(keys.map(({ id }) => id)).size === keys.length,
    { message: "must not repeat a key id", path: ["keys"] },
  )
  .refine(
    ({ activeKeyId, keys }) => keys.some(({ id }) => id === activeKeyId),
    {
      message: "must name a listed key",
      path: ["activeKeyId"],
    },
  );

export const encryptionEnvNames: Record<string, string> = {
  encryption: "JUNIOR_ENCRYPTION_KEYS",
  "encryption.activeKeyId": "JUNIOR_ENCRYPTION_KEY_ID",
};

function parseEncryptionKey(entry: string, index: number) {
  const separator = entry.indexOf(":");
  const id = entry.slice(0, separator).trim();
  const key = entry.slice(separator + 1).trim();
  if (separator < 0 || !ENCRYPTION_KEY_ID_PATTERN.test(id)) {
    throw new Error(
      `JUNIOR_ENCRYPTION_KEYS entry ${index + 1} must be <id>:<key> with an id of letters, digits, ".", "_", or "-"`,
    );
  }
  if (!isEncryptionKeyMaterial(key)) {
    throw new Error(
      `JUNIOR_ENCRYPTION_KEYS key "${id}" must be ${ENCRYPTION_KEY_BYTES} bytes in base64`,
    );
  }
  return { id, key };
}

export function readEncryption(
  env: Env,
): z.input<typeof encryptionSchema> | undefined {
  const entries = (env["JUNIOR_ENCRYPTION_KEYS"] ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) {
    return undefined;
  }
  const keys = entries.map(parseEncryptionKey);
  if (new Set(keys.map(({ id }) => id)).size !== keys.length) {
    throw new Error("JUNIOR_ENCRYPTION_KEYS must not repeat a key id");
  }
  const activeKeyId =
    env["JUNIOR_ENCRYPTION_KEY_ID"]?.trim() ||
    (keys.length === 1 ? keys[0]?.id : undefined);
  if (!activeKeyId) {
    throw new Error(
      "JUNIOR_ENCRYPTION_KEY_ID is required when JUNIOR_ENCRYPTION_KEYS has more than one key",
    );
  }
  if (!keys.some(({ id }) => id === activeKeyId)) {
    throw new Error(
      `JUNIOR_ENCRYPTION_KEY_ID "${activeKeyId}" is not in JUNIOR_ENCRYPTION_KEYS`,
    );
  }
  return { activeKeyId, keys };
}
