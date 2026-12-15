import * as z from "zod";
import {
  pluginEgressAuthSignal,
  type PluginEgressAuthRequired,
} from "@/chat/egress/plugin";
import { pluginAuthRequiredSignal } from "@/chat/services/plugin-auth-orchestration";
import type { ToolDefinition } from "@/core/tool";

class AuthRequiredSignal extends Error {
  readonly details: unknown;

  constructor(message: string, details: unknown) {
    super(message);
    this.name = "AuthRequiredSignal";
    this.details = details;
  }
}

export function throwAuthRequired(signal: PluginEgressAuthRequired): never {
  throw new AuthRequiredSignal(signal.message, pluginEgressAuthSignal(signal));
}

export function throwSandboxAuthRequired(details: unknown): void {
  const signal = pluginAuthRequiredSignal(details);
  if (signal) {
    throw new AuthRequiredSignal(
      signal.message ?? `${signal.provider} needs a sign-in.`,
      details,
    );
  }
}

export function withAuthSignalResult(tool: ToolDefinition): ToolDefinition {
  return {
    ...tool,
    async execute(args, context) {
      try {
        return await tool.execute(args, context);
      } catch (error) {
        if (!(error instanceof AuthRequiredSignal)) throw error;
        return {
          content: [{ type: "text", text: error.message }],
          details: z.json().parse(error.details),
          isError: true,
        };
      }
    },
  };
}
