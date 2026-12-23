import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { createHash } from "node:crypto";
import type {
  ListToolDefinitions,
  ToolDefinitionsKey,
} from "@/chat/tool-support/types";
import { MINUTE_MS } from "./model";
import { KEY_PREFIX, type ConnectedState } from "./request";

export interface ToolDefinitionsSource extends ToolDefinitionsKey {
  list: ListToolDefinitions;
}

export interface IdleDefinitions extends ToolDefinitionsKey {
  deploymentId: string;
  fingerprint: string;
}

interface PublishedFingerprint {
  deploymentId: string;
  firstSeenMs: number;
  fingerprint: string;
}

const RECORD_TTL_MS = 7 * 24 * 60 * MINUTE_MS;

const firstSeenKey = (deploymentId: string) =>
  `${KEY_PREFIX}:defs:first_seen:${deploymentId}`;
const fingerprintKey = (key: ToolDefinitionsKey) =>
  `${KEY_PREFIX}:defs:fingerprint:${key.platform}`;

function configuredMcpProviders(app: Pick<PluginsContext, "catalog">) {
  return app.catalog
    .getMcpProviders()
    .map(({ manifest }) => ({
      provider: manifest.name,
      displayName: manifest.displayName,
      description: manifest.description,
      allowedTools: [...(manifest.mcp?.allowedTools ?? [])].sort(),
    }))
    .sort((a, b) => a.provider.localeCompare(b.provider));
}

function definitionsFingerprint(
  app: Pick<BaseContext, "config"> &
    Pick<ThreadsContext, "stores"> &
    PluginsContext,
  { platform, list }: ToolDefinitionsSource,
): string {
  const tools = Object.entries(list(app, { platform }))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, definition]) => ({
      name,
      description: definition.description,
      inputSchema: definition.inputSchema,
      exposure: definition.exposure,
      source: definition.source,
    }));
  return createHash("sha256")
    .update(
      JSON.stringify({
        tools,
        mcpProviders: configuredMcpProviders(app),
      }),
    )
    .digest("hex")
    .slice(0, 16);
}

export async function publishDefinitions(
  app: Pick<BaseContext, "config"> &
    Pick<ThreadsContext, "stores"> &
    PluginsContext,
  state: ConnectedState,
  source: ToolDefinitionsSource,
): Promise<IdleDefinitions | undefined> {
  const deploymentId = app.config.deployment.id;
  if (!deploymentId) return undefined;
  const fingerprint = definitionsFingerprint(app, source);
  const nowMs = Date.now();
  let firstSeenMs = nowMs;
  if (
    !(await state.setIfNotExists(
      firstSeenKey(deploymentId),
      nowMs,
      RECORD_TTL_MS,
    ))
  ) {
    firstSeenMs =
      (await state.get<number>(firstSeenKey(deploymentId))) ?? nowMs;
    await state.set(firstSeenKey(deploymentId), firstSeenMs, RECORD_TTL_MS);
  }
  const published = await state.get<PublishedFingerprint>(
    fingerprintKey(source),
  );
  if (
    !published ||
    published.deploymentId === deploymentId ||
    published.firstSeenMs < firstSeenMs
  ) {
    await state.set<PublishedFingerprint>(
      fingerprintKey(source),
      { deploymentId, firstSeenMs, fingerprint },
      RECORD_TTL_MS,
    );
  }
  return { platform: source.platform, deploymentId, fingerprint };
}

export async function definitionsChanged(
  state: ConnectedState,
  definitions: IdleDefinitions,
): Promise<boolean> {
  const published = await state.get<PublishedFingerprint>(
    fingerprintKey(definitions),
  );
  return (
    published !== null &&
    published.deploymentId !== definitions.deploymentId &&
    published.fingerprint !== definitions.fingerprint
  );
}
