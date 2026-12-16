const NEON_POOLER_SUFFIX = "-pooler";
const NO_STATEMENT_TIMEOUT_OPTION = "-c statement_timeout=0";

export function readMigrationDatabaseUrl(databaseUrl: string): string {
  if (!URL.canParse(databaseUrl)) {
    return databaseUrl;
  }
  const url = new URL(databaseUrl);
  const options = url.searchParams.get("options");
  url.searchParams.set(
    "options",
    options
      ? `${options} ${NO_STATEMENT_TIMEOUT_OPTION}`
      : NO_STATEMENT_TIMEOUT_OPTION,
  );
  const [endpoint, ...domain] = url.hostname.split(".");
  if (
    endpoint?.endsWith(NEON_POOLER_SUFFIX) &&
    url.hostname.endsWith(".neon.tech")
  ) {
    url.hostname = [
      endpoint.slice(0, -NEON_POOLER_SUFFIX.length),
      ...domain,
    ].join(".");
  }
  return url.toString();
}
