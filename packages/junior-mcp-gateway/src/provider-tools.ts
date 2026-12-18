import type { CallToolResult, Tool } from "@modelcontextprotocol/server";
import pLimit from "p-limit";
import * as z from "zod";
import {
  type McpGateway,
  type Provider,
  type ProviderProblem,
  type ProviderSession,
  type ProviderTool,
  providerToolSchema,
} from "./gateway";
import { reportErrors } from "./report-errors";
import { errorResult, textResult } from "./tool-result";

export const CONNECT_ACCOUNT = "connect_account";

const LIST_CONCURRENCY = 8;

function prefix(provider: Provider): string {
  return `${provider.name.replaceAll("-", "_")}_`;
}

function hasPrefix(provider: Provider, name: string): boolean {
  return name.replaceAll("-", "_").startsWith(prefix(provider));
}

function publicName(provider: Provider, tool: string): string {
  return hasPrefix(provider, tool) ? tool : `${prefix(provider)}${tool}`;
}

function isProblem<T extends object>(
  answer: T | ProviderProblem,
): answer is ProviderProblem {
  return answer === "not_connected" || "error" in answer;
}

async function savedTools(
  { toolLists }: McpGateway,
  provider: Provider,
): Promise<ProviderTool[] | undefined> {
  const saved = await toolLists.get(provider.name);
  return z.array(providerToolSchema).safeParse(saved).data;
}

async function readTools(
  { toolLists }: McpGateway,
  session: ProviderSession,
  provider: Provider,
): Promise<ProviderTool[] | ProviderProblem> {
  const tools = await session.listTools(provider.name);
  if (!isProblem(tools)) await toolLists.set(provider.name, tools);
  return tools;
}

function problemResult(
  { connectUrl }: McpGateway,
  { displayName }: Provider,
  problem: ProviderProblem,
): CallToolResult {
  return errorResult(
    problem === "not_connected"
      ? `No ${displayName} account is connected. Ask the person to connect it at ${connectUrl}, then try again.`
      : problem.error,
  );
}

function connectAccountTool(providers: Provider[]): Tool {
  const names = providers.map((provider) => provider.displayName).join(", ");
  return {
    name: CONNECT_ACCOUNT,
    description: `Get the link where the person connects an account. These have no tools until somebody connects one: ${names}.`,
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  };
}

export function callConnectAccount({ connectUrl }: McpGateway): CallToolResult {
  return textResult(
    `Ask the person to connect the account at ${connectUrl}, then to reconnect this MCP server. Its tools show up after that.`,
  );
}

export async function listProviderTools(
  gateway: McpGateway,
  session: ProviderSession,
): Promise<Tool[]> {
  const listed = await pLimit(LIST_CONCURRENCY).map(
    gateway.providers,
    async (provider) => ({
      provider,
      tools: await reportErrors(
        gateway,
        async () =>
          (await savedTools(gateway, provider)) ??
          (await readTools(gateway, session, provider)),
        [],
      ),
    }),
  );
  const unconnected = listed
    .filter(({ tools }) => tools === "not_connected")
    .map(({ provider }) => provider);
  return [
    ...(unconnected.length > 0 ? [connectAccountTool(unconnected)] : []),
    ...listed.flatMap(({ provider, tools }) =>
      isProblem(tools)
        ? []
        : tools.map((tool) => ({
            ...tool,
            name: publicName(provider, tool.name),
          })),
    ),
  ];
}

export async function callProviderTool(
  gateway: McpGateway,
  session: ProviderSession,
  call: {
    arguments: Record<string, unknown>;
    name: string;
    signal: AbortSignal;
  },
): Promise<CallToolResult | undefined> {
  const { name, ...input } = call;
  const [provider] = gateway.providers
    .filter((candidate) => hasPrefix(candidate, name))
    .sort((left, right) => right.name.length - left.name.length);
  if (!provider) return undefined;
  const tools = await readTools(gateway, session, provider);
  if (isProblem(tools)) return problemResult(gateway, provider, tools);
  const tool = tools.find(
    (candidate) => publicName(provider, candidate.name) === name,
  );
  if (!tool) return undefined;
  const result = await session.callTool({
    ...input,
    provider: provider.name,
    tool: tool.name,
  });
  return isProblem(result) ? problemResult(gateway, provider, result) : result;
}
