import { createHash, randomBytes } from "node:crypto";

/** One PKCE pair (RFC 7636): keep the verifier, send the S256 challenge. */
export function createPkcePair(): { challenge: string; verifier: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { challenge, verifier };
}

/** Add the S256 challenge to a provider authorization URL. */
export function setPkceChallenge(
  params: URLSearchParams,
  challenge: string,
): void {
  params.set("code_challenge", challenge);
  params.set("code_challenge_method", "S256");
}
