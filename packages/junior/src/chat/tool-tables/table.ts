import type { BaseContext } from "@/base-context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import type { EventCatalog } from "@/chat/events/catalog";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SkillMetadata } from "@/chat/skill-types";
import type { SlackToolContext } from "@/chat/tool-runtime/slack-context";
import type {
  CreateToolsOptions,
  ToolDefinitionsKey,
  ToolHooks,
  ToolRuntimeContext,
} from "@/chat/tool-runtime/types";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { StaticZodToolDefinition } from "@/chat/tool-support/zod-tool";
import type { ThreadsContext } from "@/threads/context";
import type { TurnBehavior } from "@/threads/kind-behavior";

type TurnTools = TurnBehavior["tools"];

export interface ToolScope extends ToolDefinitionsKey {
  app: Pick<BaseContext, "config"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins"> &
    CoreHooksContext;
  listedTools: TurnTools;
}

export interface ToolRun<TApp = EngineAppContext> {
  availableSkills: SkillMetadata[];
  canSendFilesToActiveThread: boolean;
  catalog: EventCatalog;
  catalogTools: () => Record<string, AnyToolDefinition>;
  context: ToolRuntimeContext<TApp>;
  hooks: ToolHooks;
  modelCost: { threadId: string; turnId?: string };
  options: CreateToolsOptions;
  slack: SlackToolContext | undefined;
}

export type ToolBuilder<TApp = EngineAppContext> = (
  run: ToolRun<TApp>,
) => AnyToolDefinition | undefined;

interface ToolRules {
  disabledReason?: (context: ToolRuntimeContext) => string | undefined;
}

export interface StaticToolRules extends ToolRules {
  when?: (scope: ToolScope) => boolean;
}

export interface StaticTool<TApp = EngineAppContext> extends StaticToolRules {
  definition: (scope: ToolScope) => StaticZodToolDefinition;
  build: ToolBuilder<TApp>;
}

export interface RunBuiltTool<TApp = EngineAppContext> extends ToolRules {
  runBuilt: true;
  name?: string;
  build: ToolBuilder<TApp>;
}

export type ToolTable<TApp = EngineAppContext> = Record<
  string,
  StaticTool<TApp> | RunBuiltTool<TApp>
>;

export function toolTable<TApp = EngineAppContext>(
  table: ToolTable<TApp>,
): ToolTable<TApp> {
  return table;
}

export function staticTool<TApp = EngineAppContext>(
  definition: StaticZodToolDefinition,
  build: ToolBuilder<TApp>,
  rules: StaticToolRules = {},
): StaticTool<TApp> {
  return { ...rules, definition: () => definition, build };
}

export function runBuiltTool<TApp = EngineAppContext>(
  build: ToolBuilder<TApp>,
  rules: ToolRules & { name?: string } = {},
): RunBuiltTool<TApp> {
  return { ...rules, runBuilt: true, build };
}

export function disabledUnless(
  allows: (turnTools: TurnTools) => boolean,
  reason: string,
): Required<ToolRules> {
  return {
    disabledReason: ({ turnTools }) => (allows(turnTools) ? undefined : reason),
  };
}

export function forTurnsThat(
  allow: (turnTools: TurnTools) => boolean,
  reason: string,
): Required<StaticToolRules> {
  return {
    ...disabledUnless(allow, reason),
    when: ({ listedTools }) => allow(listedTools),
  };
}

export function withDisabledReason(
  tool: AnyToolDefinition,
  reason: string | undefined,
): AnyToolDefinition {
  return reason ? { ...tool, disabledReason: reason } : tool;
}
