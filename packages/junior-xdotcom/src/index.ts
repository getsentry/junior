/**
 * X plugin runtime boundary. Sandbox reads get the app-only Bearer Token.
 * Posts and mention polls run on the host as Junior's own X account, which
 * an Admin connects as the service account. `xdotcom_post` replies to and
 * @mentions only allowlisted accounts.
 */
import {
  defineJuniorPlugin,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { runMentionsHeartbeat, xdotcomEvents } from "./mentions.js";
import { xdotcomPostTool } from "./tools/post.js";
import { xdotcomSettings, type XdotcomPluginOptions } from "./settings.js";
import { X_CLIENT_ID_ENV, X_OPERATIONS } from "./x-api.js";

export type { XdotcomPluginOptions };

/** Register X reads, Junior's X posts, and mention Events. */
export function xdotcomPlugin(
  options: XdotcomPluginOptions = {},
): PluginRegistration {
  const settings = xdotcomSettings(options);
  return defineJuniorPlugin({
    packageName: "@sentry/junior-xdotcom",
    events: xdotcomEvents,
    manifest: {
      name: "xdotcom",
      displayName: "X",
      description:
        "X (Twitter) post search, post lookup, and user timelines, plus posts, allowlisted replies, and mention events as the install's X account",
      credentials: {
        type: "oauth-bearer",
        domains: ["api.x.com"],
        // App-only auth has no user context, so X rejects Sandbox writes.
        authTokenEnv: "X_BEARER_TOKEN",
      },
      oauth: {
        clientIdEnv: X_CLIENT_ID_ENV,
        clientSecretEnv: "X_CLIENT_SECRET",
        authorizeEndpoint: "https://x.com/i/oauth2/authorize",
        tokenEndpoint: "https://api.x.com/2/oauth2/token",
        // `offline.access` gets a refresh token. X access tokens last 2 hours.
        scope: "tweet.read tweet.write users.read offline.access",
        tokenAuthMethod: "basic",
        pkce: true,
      },
      accounts: {
        userOAuth: false,
        serviceAccount: { operations: Object.values(X_OPERATIONS) },
      },
      envVars: {
        X_BEARER_TOKEN: {},
        [X_CLIENT_ID_ENV]: {},
        X_CLIENT_SECRET: {},
      },
      // The skill's curl calls send no credential. Junior adds it.
      toolsSendNoCredential: true,
      reviewContext:
        "Every post that xdotcom_post publishes is public on X under the install's own X account, and anyone on the internet can read it.",
    },
    hooks: {
      tools() {
        return { post: xdotcomPostTool(settings) };
      },
      async heartbeat(ctx) {
        await runMentionsHeartbeat({
          egress: ctx.egress,
          events: ctx.events,
          settings,
          state: ctx.state,
        });
      },
    },
  });
}
