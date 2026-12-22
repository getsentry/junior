import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { createOAuthGatewayLink } from "@/chat/oauth-gateway";
import { GET as openGateway } from "@/handlers/oauth-gateway";

export type GatewayRedirect = { cookie: string; providerUrl: string };

export function gatewayRedirect(response: Response): GatewayRedirect {
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  const providerUrl = response.headers.get("location");
  if (response.status !== 302 || !cookie || !providerUrl) {
    throw new Error(`The sign-in link returned ${response.status}`);
  }
  return { cookie, providerUrl };
}

export async function openSignInLink(
  app: Pick<AppContext, "config" | "sql" | "state">,
  link: string,
  signedInUser?: User,
): Promise<GatewayRedirect> {
  return gatewayRedirect(
    await openGateway(app, new Request(link), link.split("/").at(-1)!, {
      botName: app.config.bot.name,
      signedInUser,
    }),
  );
}

export async function signInBrowserCookie(
  app: Pick<AppContext, "config" | "sql" | "state">,
  state: string,
): Promise<string> {
  const link = await createOAuthGatewayLink(app, {
    authorizationUrl: "https://provider.example.com/authorize",
    credentialUserId: "U123",
    expiresInMs: 60_000,
    provider: "provider",
    state,
  });
  return (await openSignInLink(app, link)).cookie;
}
