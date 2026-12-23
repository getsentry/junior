import type { EventTaskFacts } from "@/chat/events/watch-creator";
import type { ActiveMcpCatalogSummary } from "@/chat/mcp/active-catalog";
import type { RepositoryInstructions } from "@/chat/repository-instructions-types";
import type { SandboxRef } from "@/chat/sandbox/ref";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-types";
import type { ToolPlan } from "@/chat/tool-exposure";
import type { ClaimedTurn } from "@/core/turn/state";
import type { BaseContext } from "@/base-context";
import type { AttachmentsContext } from "@/chat/attachments/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import type { SkillsContext } from "@/chat/skills-context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { ThreadsContext } from "@/threads/context";

export interface TurnStepsContext {
  builtSystemPrompts: BuiltSystemPrompts | undefined;
  stepToolPlans: WeakMap<
    ClaimedTurn,
    ToolPlan & {
      activeMcpCatalogs: ActiveMcpCatalogSummary[];
      repliesOnWeb: boolean;
      sandbox: {
        captureRepositoryInstructions(
          signal?: AbortSignal,
        ): Promise<RepositoryInstructions | undefined>;
        sandboxRef(): SandboxRef | undefined;
      };
      switchedEvents: ReadonlyMap<string, EventTaskFacts>;
    }
  >;
}

export interface EngineAppContext
  extends
    BaseContext,
    ThreadsContext,
    PluginsContext,
    ObjectCardsContext,
    SandboxContext,
    AttachmentsContext,
    GatewayProvidersContext,
    SkillsContext,
    SlackWorkspaceContext,
    TurnStepsContext,
    CoreHooksContext {
  coreRegistrations: CoreHooksContext["coreRegistrations"];
}
