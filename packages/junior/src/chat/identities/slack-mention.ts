export function slackMention(userId: string): string {
  return `<@${userId}>`;
}

const SLACK_USER_MENTION_RE = /<@([UW][A-Z0-9]+)(?:\|[^<>]*)?>/g;

export function labelSlackMentions(
  text: string,
  names: ReadonlyMap<string, string>,
): string {
  return text.replace(SLACK_USER_MENTION_RE, (mention: string, id: string) => {
    const name = names.get(id);
    return name ? `<@${id}|${name.replace(/[<>|]/g, "")}>` : mention;
  });
}

export function slackMentionedUserIds(text: string): string[] {
  return [
    ...new Set([...text.matchAll(SLACK_USER_MENTION_RE)].map((m) => m[1]!)),
  ];
}
