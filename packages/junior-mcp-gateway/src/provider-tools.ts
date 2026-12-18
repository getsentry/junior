import { setTimeout } from "node:timers/promises";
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
const LIST_TIMEOUT_MS = 10_000;

const savedToolsSchema = z.array(providerToolSchema);

function publicName(provider: Provider, tool: string): string {
  return `${provider.name}__${tool}`;
}

function isProblem<T extends object>(
  answer: T | ProviderProblem,
): answer is ProviderProblem {
  return answer === "needs_sign_in" || "error" in answer;
}

async function readTools(
  { toolLists }: McpGateway,
  session: ProviderSession,
  provider: Provider,
): Promise<ProviderTool[] | ProviderProblem> {
  const tools = await session.listTools(provider.name);
  if (!isProblem(tools) && tools.length > 0) {
    await toolLists.save(provider.name, tools);
  }
  return tools;
}

async function readToolsInTime(
  gateway: McpGateway,
  session: ProviderSession,
  provider: Provider,
): Promise<ProviderTool[] | ProviderProblem> {
  const tools = await Promise.race([
    readTools(gateway, session, provider),
    setTimeout(LIST_TIMEOUT_MS, undefined, { ref: false }),
  ]);
  if (!tools)
    throw new Error(`${provider.name} did not list its tools in time`);
  return tools;
}

function connectStep({ connectUrl }: McpGateway): string {
  return `Ask the person to connect the account at ${connectUrl}. If it shows as connected there, they disconnect it first.`;
}

function problemResult(
  gateway: McpGateway,
  { displayName }: Provider,
  problem: ProviderProblem,
): CallToolResult {
  return errorResult(
    problem === "needs_sign_in"
      ? `${displayName} needs a sign-in. ${connectStep(gateway)} Then try again.`
      : problem.error,
  );
}

function connectAccountTool(providers: Provider[]): Tool {
  const names = providers.map((provider) => provider.displayName).join(", ");
  return {
    name: CONNECT_ACCOUNT,
    description: `Get the link where the person connects an account. These have no tools until the person signs in: ${names}.`,
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, openWorldHint: false },
  };
}

export function callConnectAccount(gateway: McpGateway): CallToolResult {
  return textResult(
    `${connectStep(gateway)} Then they reconnect this MCP server, and the tools show up.`,
  );
}

export async function listProviderTools(
  gateway: McpGateway,
  session: ProviderSession,
): Promise<Tool[]> {
  const saved = await reportErrors(
    gateway,
    () => gateway.toolLists.readAll(),
    {},
  );
  const listed = await pLimit(LIST_CONCURRENCY).map(
    gateway.providers,
    async (provider) => ({
      provider,
      tools:
        savedToolsSchema.safeParse(saved[provider.name]).data ??
        (await reportErrors(
          gateway,
          () => readToolsInTime(gateway, session, provider),
          [],
        )),
    }),
  );
  const unconnected = listed
    .filter(({ tools }) => tools === "needs_sign_in")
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
  const provider = gateway.providers.find((candidate) =>
    name.startsWith(publicName(candidate, "")),
  );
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
