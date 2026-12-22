export interface JuniorDashboardOptions {
  authPath?: string;
  authRequired?: boolean;
  basePath?: string;
  baseURL?: string;
  disabled?: boolean;
  mockThreads?: boolean;
  sessionMaxAgeSeconds?: number;
  trustedOrigins?: string[];
}
