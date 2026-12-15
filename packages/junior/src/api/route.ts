import type { User } from "@sentry/junior-plugin-api";

export type JuniorApiVariables = {
  viewer?: User;
};

export type JuniorApiEnv = {
  Variables: JuniorApiVariables;
};

export type AuthenticatedApiEnv = {
  Variables: Omit<JuniorApiVariables, "viewer"> & { viewer: User };
};
