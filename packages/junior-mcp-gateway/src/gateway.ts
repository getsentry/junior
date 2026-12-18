import type { CallToolResult } from "@modelcontextprotocol/server";
import * as z from "zod";

export const providerToolSchema = z.object({
  name: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  inputSchema: z.looseObject({ type: z.literal("object") }),
  annotations: z
    .object({
      title: z.string().optional(),
      readOnlyHint: z.boolean().optional(),
      destructiveHint: z.boolean().optional(),
      idempotentHint: z.boolean().optional(),
      openWorldHint: z.boolean().optional(),
    })
    .optional(),
});

export type ProviderTool = z.output<typeof providerToolSchema>;

export type ToolResult = Pick<CallToolResult, "content" | "structuredContent">;

export type ProviderProblem = "needs_sign_in" | { error: string };

export interface ProviderSession {
  callTool(call: {
    arguments: Record<string, unknown>;
    provider: string;
    signal: AbortSignal;
    tool: string;
  }): Promise<ToolResult | ProviderProblem>;
  close(): Promise<void>;
  listTools(provider: string): Promise<ProviderTool[] | ProviderProblem>;
}

export interface Provider {
  displayName: string;
  name: string;
}

export interface Skill {
  description: string;
  name: string;
}

export interface McpGateway {
  connectUrl: string;
  onError(error: unknown): void;
  openSession(): ProviderSession;
  providers: readonly Provider[];
  skills: {
    list(): Promise<Skill[]>;
    read(name: string, file?: string): Promise<string | undefined>;
  };
  toolLists: {
    readAll(): Promise<Record<string, unknown>>;
    save(provider: string, tools: ProviderTool[]): Promise<void>;
  };
  version: string;
}
