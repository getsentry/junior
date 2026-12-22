import { createECDH, randomBytes, type ECDH } from "node:crypto";
import { createRequire } from "node:module";
import { http, HttpResponse } from "msw";

const ece = createRequire(createRequire(import.meta.url).resolve("web-push"))(
  "http_ece",
) as {
  decrypt(
    body: Buffer,
    params: { authSecret: Buffer; privateKey: ECDH; version: "aes128gcm" },
  ): Buffer;
};

export function createWebPushPhone() {
  const auth = randomBytes(16);
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const endpoint = "https://fcm.googleapis.com/fcm/send/phone";
  return {
    subscription: {
      endpoint,
      keys: {
        auth: auth.toString("base64url"),
        p256dh: ecdh.getPublicKey().toString("base64url"),
      },
    },
    receive: (onPush: (payload: Record<string, unknown>) => void) =>
      http.post(endpoint, async ({ request }) => {
        const plain = ece.decrypt(Buffer.from(await request.arrayBuffer()), {
          authSecret: auth,
          privateKey: ecdh,
          version: "aes128gcm",
        });
        onPush(JSON.parse(plain.toString("utf8")));
        return new HttpResponse(null, { status: 201 });
      }),
  };
}
