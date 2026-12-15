const LEADING_MENTION_BEFORE_STEERING_RE =
  /^(\s*(?:<@[^>]+>|@[A-Za-z0-9._-]+\b)[\s,:-]*)!!\s*/;

export function stripLeadingSteeringOverride(text: string): string {
  return text
    .replace(LEADING_MENTION_BEFORE_STEERING_RE, "$1")
    .replace(/^\s*!!\s*/, "");
}
