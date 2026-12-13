/** Response header that reports the running Junior version. */
export const DASHBOARD_VERSION_HEADER = "x-junior-version";

/**
 * Response header that names the dashboard client build that the server
 * serves: the file name of its content-hashed entry. A deploy can change the
 * client without a new Junior version, so open tabs compare this name.
 */
export const DASHBOARD_BUILD_HEADER = "x-junior-dashboard-build";
