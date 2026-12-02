// A plugin tool of a core Turn that needs a sign-in stops with main's
// `auth_required` signal, as main's plugin auth stops it. The step gives the
// signal to the auth gate as the call's result.
import * as z from "zod";
import {
  pluginEgressAuthSignal,
  type PluginEgressAuthRequired,
} from "@/chat/egress/plugin";
import { pluginAuthRequiredSignal } from "@/chat/services/plugin-auth-orchestration";
import type { ToolDefinition } from "@/core/tool";

/** Stops a plugin tool call. `details` holds main's `auth_required` signal. */
class AuthRequiredSignal extends Error {
  readonly details: unknown;

  constructor(message: string, details: unknown) {
    super(message);
    this.name = "AuthRequiredSignal";
    this.details = details;
  }
}

/** Throws the signal of plugin egress that needs a sign-in. */
export function throwAuthRequired(signal: PluginEgressAuthRequired): never {
  throw new AuthRequiredSignal(signal.message, pluginEgressAuthSignal(signal));
}

/** Throws the signal in a plugin's sandbox command result, if it has one. */
export function throwSandboxAuthRequired(details: unknown): void {
  const signal = pluginAuthRequiredSignal(details);
  if (signal) {
    throw new AuthRequiredSignal(
      signal.message ?? `${signal.provider} needs a sign-in.`,
      details,
    );
  }
}

/** Wraps `tool`: a call that stops with the signal gives it as its result. */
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
