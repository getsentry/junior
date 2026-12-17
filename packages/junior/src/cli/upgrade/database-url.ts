const NEON_POOLER_SUFFIX = "-pooler";

export function readMigrationDatabaseUrl(databaseUrl: string): string {
  if (!URL.canParse(databaseUrl)) {
    return databaseUrl;
  }
  const url = new URL(databaseUrl);
  const [endpoint, ...domain] = url.hostname.split(".");
  if (
    !endpoint?.endsWith(NEON_POOLER_SUFFIX) ||
    !url.hostname.endsWith(".neon.tech")
  ) {
    return databaseUrl;
  }
  url.hostname = [
    endpoint.slice(0, -NEON_POOLER_SUFFIX.length),
    ...domain,
  ].join(".");
  return url.toString();
}
