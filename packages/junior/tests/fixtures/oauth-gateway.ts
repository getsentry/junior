import type { AppContext } from "@/app/context-types";
import { GET as oauthGatewayGET } from "@/handlers/oauth-gateway";

export interface OpenedOAuthLink {
  cookie: string;
  providerUrl: string;
  state: string;
}

export async function openOAuthLink(
  app: Pick<AppContext, "sql" | "state">,
  link: string,
): Promise<OpenedOAuthLink> {
  const linkId = new URL(link).pathname.split("/").at(-1) ?? "";
  const response = await oauthGatewayGET(app, new Request(link), linkId, {
    botName: "Junior",
    signedInUser: undefined,
  });
  const providerUrl = response.headers.get("location");
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!providerUrl || !cookie) {
    throw new Error(`The sign-in link returned ${response.status}`);
  }
  const state = new URL(providerUrl).searchParams.get("state");
  if (!state) throw new Error("The provider URL has no state");
  return { cookie, providerUrl, state };
}
