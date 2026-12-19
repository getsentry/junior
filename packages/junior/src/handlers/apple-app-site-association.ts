export const APPLE_APP_SITE_ASSOCIATION_PATH =
  "/.well-known/apple-app-site-association";

const JUNIOR_IOS_APP_ID = "97JCY7859U.io.sentry.junior";

const IOS_APP_LINK_COMPONENTS = [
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

export function GET(): Response {
  return Response.json({
    applinks: {
      details: [
        { appIDs: [JUNIOR_IOS_APP_ID], components: IOS_APP_LINK_COMPONENTS },
      ],
    },
  });
}
