import packageMetadata from "../package.json" with { type: "json" };

export const JUNIOR_VERSION =
  typeof packageMetadata.version === "string" && packageMetadata.version.trim()
    ? packageMetadata.version
    : "unknown";
