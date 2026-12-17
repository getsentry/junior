export interface PluginHttpCacheRequest {
  scope: string;
  ttlMs: number;
  url: string;
  send(headers: Record<string, string>): Promise<Response>;
}

export interface PluginHttpCache {
  fetch(request: PluginHttpCacheRequest): Promise<Response>;
}
