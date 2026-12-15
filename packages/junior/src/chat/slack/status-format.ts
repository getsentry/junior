const SLACK_STATUS_MAX_LENGTH = 50;

export function truncateStatusText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return "";
  }
  if (trimmed.length <= SLACK_STATUS_MAX_LENGTH) {
    return trimmed;
  }
  return `${trimmed.slice(0, SLACK_STATUS_MAX_LENGTH - 3).trimEnd()}...`;
}
