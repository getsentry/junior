import { getVercelOidcToken } from "@vercel/oidc";
import { toOptionalTrimmed } from "@/config/optional-string";

export type GatewayCredential = {
  mode: "oidc" | "api_key" | "none";
  token: string;
};

const UNAUTHENTICATED_GATEWAY_TOKEN = "unauthenticated";

export async function resolveGatewayCredential(
  apiKey: string | undefined,
): Promise<GatewayCredential> {
  try {
    const oidcToken = toOptionalTrimmed(await getVercelOidcToken());
    if (oidcToken) {
      return { mode: "oidc", token: oidcToken };
    }
  } catch {}

  const key = toOptionalTrimmed(apiKey);
  if (key) {
    return { mode: "api_key", token: key };
  }

  return { mode: "none", token: UNAUTHENTICATED_GATEWAY_TOKEN };
}

export async function getGatewayApiKey(
  apiKey: string | undefined,
): Promise<string> {
  return (await resolveGatewayCredential(apiKey)).token;
}
