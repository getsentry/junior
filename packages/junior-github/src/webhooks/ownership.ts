import { lexer, type Token, type Tokens } from "marked";

const GITHUB_BOT_NOREPLY_EMAIL =
  /^(?<userId>[1-9]\d*)\+(?<login>[^@]+\[bot\])@users\.noreply\.github\.com$/i;

interface GitHubBotIdentity {
  login: string;
  userId: number;
}

function parseGitHubBotIdentity(
  value: string | undefined,
): GitHubBotIdentity | undefined {
  const match = GITHUB_BOT_NOREPLY_EMAIL.exec(value?.trim() ?? "");
  const login = match?.groups?.["login"];
  const userId = match?.groups?.["userId"];
  if (!login || !userId) return undefined;
  return {
    login,
    userId: Number(userId),
  };
}

export function botLoginFromEmail(
  value: string | undefined,
): string | undefined {
  return parseGitHubBotIdentity(value)?.login;
}

export function isBotLogin(
  login: string | null | undefined,
  botEmail: string | undefined,
): boolean {
  const botLogin = botLoginFromEmail(botEmail)?.toLowerCase();
  return Boolean(botLogin && login?.trim().toLowerCase() === botLogin);
}

export function botUserIdFromEmail(
  value: string | undefined,
): number | undefined {
  return parseGitHubBotIdentity(value)?.userId;
}

const HTML_QUOTE_OPEN = /<\s*blockquote\b/i;

function isList(token: Token): token is Tokens.List {
  return token.type === "list";
}

function isTable(token: Token): token is Tokens.Table {
  return token.type === "table";
}

function childTokens(token: Token): readonly Token[] {
  if (isList(token)) return token.items.flatMap((item) => item.tokens);
  if (isTable(token)) {
    return [token.header, ...token.rows].flat().flatMap((cell) => cell.tokens);
  }
  return "tokens" in token && token.tokens ? token.tokens : [];
}

function hasHtmlQuote(token: Token): boolean {
  return (
    (token.type === "html" && HTML_QUOTE_OPEN.test(token.raw)) ||
    childTokens(token).some(hasHtmlQuote)
  );
}

export function splitCommentText(
  text: string | null | undefined,
  options: { withoutCode?: boolean } = {},
): { other?: string; own?: string } {
  if (!text) return {};
  const other: string[] = [];
  const removed = (token: Token): boolean =>
    token.type === "blockquote" ||
    token.type === "html" ||
    (options.withoutCode === true &&
      (token.type === "code" || token.type === "codespan"));
  const hasRemoved = (token: Token): boolean =>
    removed(token) || childTokens(token).some(hasRemoved);
  let afterHtmlQuote = false;
  const tokenText = (tokens: readonly Token[], separator = ""): string =>
    tokens
      .map((token): string => {
        if (afterHtmlQuote || hasHtmlQuote(token)) {
          afterHtmlQuote = true;
          other.push(token.raw);
          return "\n";
        }
        if (removed(token)) {
          other.push(token.raw);
          return token.type === "codespan" ? " " : "\n";
        }
        if (!hasRemoved(token)) return token.raw;
        if (isList(token)) {
          return token.items
            .map((item) => tokenText(item.tokens, "\n").trim())
            .filter(Boolean)
            .map((item) => `- ${item}`)
            .join("\n");
        }
        if (isTable(token)) {
          return [token.header, ...token.rows]
            .map((row) => row.map((cell) => tokenText(cell.tokens)).join(" | "))
            .join("\n");
        }
        return tokenText(childTokens(token));
      })
      .join(separator);
  const own = tokenText(lexer(text, { gfm: true }))
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const rest = other
    .map((part) => part.trim())
    .filter(Boolean)
    .join("\n\n");
  return {
    ...(own ? { own } : undefined),
    ...(rest ? { other: rest } : undefined),
  };
}

export function mentionsBotLogin(
  text: string,
  botEmail: string | undefined,
): boolean {
  const slug = botLoginFromEmail(botEmail)?.replace(/\[bot\]$/i, "");
  if (!slug) return false;
  const escaped = slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^\\w-])@${escaped}(?![\\w-])`, "i").test(
    splitCommentText(text, { withoutCode: true }).own ?? "",
  );
}
