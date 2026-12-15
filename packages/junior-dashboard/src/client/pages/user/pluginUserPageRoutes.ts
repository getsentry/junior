export function pluginUserPagePath(pluginName: string, pageId: string): string {
  if (pluginName === "memory" && pageId === "memories") return "/memories";
  return `/plugins/${encodeURIComponent(pluginName)}/${encodeURIComponent(pageId)}`;
}

const PLUGIN_PAGE_PATH = /^\/plugins\/([^/]+)\/([^/]+)$/;

export function pluginUserPageApiPath(pagePath: string): string | undefined {
  const match = PLUGIN_PAGE_PATH.exec(pagePath);
  return match ? `/api/user-pages/${match[1]}/${match[2]}` : undefined;
}

export function pluginUserPageRecordPath(
  pagePath: string,
  recordId: string,
): string {
  return `${pagePath}#${encodeURIComponent(pluginUserPageRecordAnchor(recordId))}`;
}

export function pluginUserPageRecordAnchor(recordId: string): string {
  return `record-${recordId}`;
}
