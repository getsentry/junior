export type ActiveMcpCatalogSummary =
  | { provider: string; available_tool_count: number }
  | { provider: string; needs_sign_in: true };
