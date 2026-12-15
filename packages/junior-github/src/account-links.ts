import type {
  ObjectAnnotation,
  PluginObjectLinkDefinition,
} from "@sentry/junior-plugin-api";

const GITHUB_LOGIN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,38}$/;

const NON_ACCOUNT_PATHS = new Set([
  "about",
  "apps",
  "codespaces",
  "collections",
  "contact",
  "copilot",
  "dashboard",
  "enterprise",
  "events",
  "explore",
  "features",
  "issues",
  "login",
  "logout",
  "marketplace",
  "new",
  "notifications",
  "organizations",
  "pricing",
  "pulls",
  "search",
  "security",
  "settings",
  "signup",
  "sponsors",
  "stars",
  "topics",
  "trending",
]);

function githubAccountCard(login: string): ObjectAnnotation {
  return {
    kind: "object",
    objectType: "person",
    key: `github:${login.toLowerCase()}`,
    label: login,
    title: login,
    url: `https://github.com/${login}`,
    displayType: "GitHub account",
    facts: { type: "person", githubHandle: login },
  };
}

export const githubAccountLinks: PluginObjectLinkDefinition = {
  filters: [{ host: "github.com", pathPattern: "/*" }],
  cacheOnlyReads: true,
  canView: async () => true,
  objectTypes: ["person"],
  async resolve(ctx, url) {
    const login = url.pathname.split("/")[1] ?? "";
    if (
      !GITHUB_LOGIN_PATTERN.test(login) ||
      NON_ACCOUNT_PATHS.has(login.toLowerCase())
    ) {
      return undefined;
    }
    return (
      (await ctx.findPerson({ provider: "github", handle: login })) ??
      githubAccountCard(login)
    );
  },
};
