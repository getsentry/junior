export function assertNoLegacyAllowedDomains(
  dashboardOptionKeys: readonly string[],
) {
  if (dashboardOptionKeys.includes("allowedGoogleDomains")) {
    throw new Error(
      "dashboard.allowedGoogleDomains was removed; set createApp({ allowedDomains }) instead",
    );
  }
}
