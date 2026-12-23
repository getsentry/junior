import { and, eq, isNotNull } from "drizzle-orm";
import type { User } from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context-types";
import { escapeHtml } from "@/html-page";
import { logWarn } from "@/chat/logging";
import type { OAuthCallbackRoute } from "@/chat/oauth-authorization";
import {
  claimOAuthGatewayBrowser,
  isOAuthCallbackFromGatewayBrowser,
  readOAuthGatewayLink,
  recordOAuthBrowserRefused,
  type OAuthLinkOwner,
} from "@/chat/oauth-gateway";
import { parseSlackUserId } from "@/chat/slack-format/ids";
import { juniorIdentities } from "@/db/schema";
import { htmlCallbackResponse } from "@/handlers/oauth-html";
import { webActorUserIds } from "@/chat/credentials/legacy-web-actor-id";

function page(
  botName: string,
  title: string,
  message: string,
  status: number,
): Response {
  return htmlCallbackResponse(escapeHtml(title), escapeHtml(message), status, {
    botName,
  });
}

async function belongsToSomeoneElse(
  app: Pick<AppContext, "sql">,
  signedInUser: User,
  credentialUserId: string,
): Promise<boolean> {
  const ownsCredentials =
    webActorUserIds(signedInUser).includes(credentialUserId) ||
    signedInUser.identities.some(
      (identity) =>
        identity.provider === "slack" &&
        identity.providerSubjectId === credentialUserId,
    );
  if (ownsCredentials) return false;
  const slackUserId = parseSlackUserId(credentialUserId);
  if (!slackUserId) return true;
  const rows = await app.sql
    .db()
    .select({ userId: juniorIdentities.userId })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.provider, "slack"),
        eq(juniorIdentities.providerSubjectId, slackUserId),
        isNotNull(juniorIdentities.userId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function GET(
  app: Pick<AppContext, "config" | "sql" | "state">,
  request: Request,
  presentedLink: string,
  options: { botName: string; signedInUser: User | undefined },
): Promise<Response> {
  if (request.method === "HEAD") {
    return new Response(null, {
      status: 204,
      headers: { "cache-control": "no-store" },
    });
  }
  const { botName, signedInUser } = options;
  const link = await readOAuthGatewayLink(app, presentedLink);
  if (!link) {
    return page(
      botName,
      "Link expired",
      `This link has expired. Ask ${botName} again to get a new link.`,
      400,
    );
  }
  if (
    signedInUser &&
    (await belongsToSomeoneElse(app, signedInUser, link.credentialUserId))
  ) {
    logWarn("oauth.gateway.owner_mismatch");
    return page(
      botName,
      "This link is for someone else",
      `${botName} sent this link to another person. Ask ${botName} to connect your own account.`,
      403,
    );
  }
  const claim = await claimOAuthGatewayBrowser(app, request, link);
  if (claim.status === "opened_elsewhere") {
    logWarn("oauth.gateway.opened_elsewhere");
    await recordOAuthBrowserRefused(app, link);
    return page(
      botName,
      "Link already opened",
      `This link was opened in another browser. Finish there, or ask ${botName} for a new link.`,
      409,
    );
  }
  const headers = new Headers({
    "cache-control": "no-store",
    location: link.authorizationUrl,
    "referrer-policy": "no-referrer",
  });
  if (claim.status === "claimed") headers.set("set-cookie", claim.setCookie);
  return new Response(null, { status: 302, headers });
}

export async function rejectCallbackFromOtherBrowser(
  app: Pick<AppContext, "config" | "state">,
  request: Request,
  input: {
    botName: string;
    callback: OAuthCallbackRoute;
    owner: OAuthLinkOwner;
    state: string;
  },
): Promise<Response | undefined> {
  if (
    input.callback === "loopback" ||
    (await isOAuthCallbackFromGatewayBrowser(app, request, input.state))
  ) {
    return undefined;
  }
  logWarn("oauth.callback.browser_mismatch", {
    "app.credential.provider": input.owner.provider,
  });
  await recordOAuthBrowserRefused(app, input.owner);
  return page(
    input.botName,
    "Not started in this browser",
    `Ask ${input.botName} for a new link, then open it in this browser.`,
    403,
  );
}
