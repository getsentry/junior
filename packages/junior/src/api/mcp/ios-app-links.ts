/**
 * The Apple App Site Association document, which lets Junior's iOS app
 * (`apps/ios`) open dashboard links, such as the ones in Slack, as universal
 * links. iOS reads it only for the domains in the app's associated domains
 * entitlement, so other Junior installs serve it with no effect.
 */

export const IOS_APP_SITE_ASSOCIATION_PATH =
  "/.well-known/apple-app-site-association";

// Team ID and bundle ID, as in `apps/ios/Signing.xcconfig`.
const IOS_APP_ID = "97JCY7859U.io.sentry.junior";

// The query item that the app adds to a dashboard link that it opens in the
// browser (`JuniorServer.webPage`), so iOS does not give the link back to
// the app.
const IOS_OPEN_ON_WEB_QUERY = { web: "1" };

// iOS uses the first component that matches. `*` also matches `/`, so the
// excludes leave only the pages that the app shows: one Conversation, the
// Inbox, and one Automation.
const components = [
  { "?": IOS_OPEN_ON_WEB_QUERY, exclude: true },
  { "/": "/inbox", "?": { snooze: "?*" }, exclude: true },
  { "/": "/inbox" },
  { "/": "/conversations/new", exclude: true },
  { "/": "/conversations/*/*", exclude: true },
  { "/": "/conversations/*" },
  { "/": "/automations/runs", exclude: true },
  { "/": "/automations/list", exclude: true },
  { "/": "/automations/*/*", exclude: true },
  { "/": "/automations/*" },
];

/** Serve the App Site Association document of the iOS app. */
export function iosAppSiteAssociation(): Response {
  return Response.json({
    applinks: { details: [{ appIDs: [IOS_APP_ID], components }] },
  });
}
