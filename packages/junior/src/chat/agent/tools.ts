import type { AppContext } from "@/app/context-types";
import { type AgentTools } from "@/threads/kind-behavior";
import type {
  ParentMessageSource,
  Destination,
  EventAutomationSource,
  PluginDispatchSource,
  EventSource,
  ScheduledAutomationSource,
} from "@sentry/junior-plugin-api";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import {
  planToolExposure,
  type PlannedToolExposure,
} from "@/chat/tool-exposure";
import type { Actor } from "@/chat/actor";
import { toolInvocationDestination, type AgentRun } from "@/chat/agent/types";
import { completeObject } from "@/chat/core-model";
import { createAgentGuardian } from "@/chat/guardian/agent/guardian";
import type { GuardianBatch } from "@/chat/guardian/gate";
import type { Guardian } from "@/chat/guardian/guardian";
import { guardianPluginFacts } from "@/chat/guardian/policy";

export function appGuardian(
  app: AppContext,
): (batch: GuardianBatch) => Guardian {
  const options = {
    completeObject,
    destinationFacts: guardianPluginFacts(
      app.catalog.getProviders().map(({ manifest }) => manifest),
    ),
    modelId: app.config.bot.guardianModelId,
  };
  return (batch) => createAgentGuardian(app, options, batch);
}

type ToolRuntimeRoute =
  | Pick<
      Extract<ToolRuntimeContext, { source: { kind: "slack" } }>,
      "actor" | "destination" | "source" | "slackActionToken"
    >
  | Pick<
      Extract<ToolRuntimeContext, { source: { kind: "local" } }>,
      "actor" | "destination" | "source"
    >
  | Pick<
      Extract<ToolRuntimeContext, { source: { kind: "web" } }>,
      "actor" | "destination" | "source"
    >
  | {
      actor?: Actor | undefined;
      destination: Destination;
      source:
        | ParentMessageSource
        | EventAutomationSource
        | PluginDispatchSource
        | EventSource
        | ScheduledAutomationSource;
    };

export function resolveToolRuntimeRoute(args: {
  actor?: Actor | undefined;
  run: Pick<
    AgentRun,
    "destination" | "source" | "slackActionToken" | "toolChannelId"
  >;
}): ToolRuntimeRoute {
  const destination = toolInvocationDestination(args.run);
  switch (args.run.source.kind) {
    case "slack": {
      if (destination.platform !== "slack") {
        throw new TypeError("Slack tool runtime requires a Slack destination");
      }
      return {
        destination,
        actor: args.actor?.platform === "slack" ? args.actor : undefined,
        source: args.run.source,
        slackActionToken: args.run.slackActionToken,
      };
    }
    case "local": {
      if (destination.platform !== "local") {
        throw new TypeError("Local tool runtime requires a local destination");
      }
      return {
        destination,
        actor: args.actor?.platform === "local" ? args.actor : undefined,
        source: args.run.source,
      };
    }
    case "web":
      return {
        destination,
        actor: args.actor?.platform === "web" ? args.actor : undefined,
        source: args.run.source,
      };
    case "event":
    case "scheduled_automation":
    case "event_automation":
    case "plugin_dispatch":
    case "parent_message":
      return {
        destination,
        actor: args.actor,
        source: args.run.source,
      };
  }
}

export interface ToolPlan extends PlannedToolExposure {
  toolGuidance: Array<{
    name: string;
    promptGuidelines: AnyToolDefinition["promptGuidelines"];
    promptSnippet: AnyToolDefinition["promptSnippet"];
  }>;
}

export function planTools(tools: Record<string, AnyToolDefinition>): ToolPlan {
  const planned = planToolExposure(tools);
  return {
    ...planned,
    toolGuidance: Object.entries(planned.directTools).map(
      ([name, definition]) => ({
        name,
        promptGuidelines: definition.promptGuidelines,
        promptSnippet: definition.promptSnippet,
      }),
    ),
  };
}

export function canStartChildAgents(
  agents: AgentTools,
  maxAgentDepth: number,
): boolean {
  return agents === "children" || maxAgentDepth > 0;
}

export function canMessageAgents(
  agents: AgentTools,
  maxAgentDepth: number,
): boolean {
  return (
    canStartChildAgents(agents, maxAgentDepth) ||
    agents === "children_and_parent"
  );
}
