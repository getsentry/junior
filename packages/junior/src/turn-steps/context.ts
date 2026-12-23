import type { EventTaskFacts } from "@/chat/events/watch-creator";
import type { ActiveMcpCatalogSummary } from "@/chat/mcp/active-catalog";
import type { RepositoryInstructions } from "@/chat/repository-instructions-types";
import type { SandboxRef } from "@/chat/sandbox/ref";
import type { BuiltSystemPrompts } from "@/chat/system-prompt-types";
import type { ToolPlan } from "@/chat/tool-exposure";
import type { ClaimedTurn } from "@/core/turn/state";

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
