import path from "node:path";

export const GOOGLE_ACCOUNT_EMAIL = "junior@example.com";

export const googleSuite = {
  name: "google",
  env: {
    GOOGLE_CLIENT_ID: "eval-google-client-id.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "eval-google-client-secret",
    GOOGLE_WORKSPACE_ACCOUNT_EMAIL: GOOGLE_ACCOUNT_EMAIL,
  },
  provide: {
    agentOptionsModule: path.resolve(__dirname, "google-agent-options.ts"),
  },
};
