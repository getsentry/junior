import { NAV_PAGES } from "../../navPages";

export type CodeScope = "all" | "mine";

export const CODE_SCOPE_PARAM = "scope";

export const CODE_ALL_PATH = `${NAV_PAGES.code.to}?${CODE_SCOPE_PARAM}=all`;

export function codeScopeOf(search: URLSearchParams): CodeScope {
  return search.get(CODE_SCOPE_PARAM) === "all" ? "all" : "mine";
}

export type CodeRepositoryTab = "overview" | "conversations" | "changes";

export const codeRepositoryTabs: readonly CodeRepositoryTab[] = [
  "overview",
  "conversations",
  "changes",
];

export function codeRepositoryPath(
  repositoryId: string,
  tab: CodeRepositoryTab = "overview",
): string {
  const base = `/code/${encodeURIComponent(repositoryId)}`;
  return tab === "overview" ? base : `${base}/${tab}`;
}
