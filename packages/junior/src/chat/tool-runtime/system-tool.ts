import type { User } from "@sentry/junior-plugin-api";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";

const SYSTEM_TOOL_SOURCE = {
  id: "system",
  description:
    "Read this deployment's own numbers from the System page: daily usage counters, prompt cache health, and cache warming savings.",
} as const;

async function systemToolViewer(context: ToolRuntimeContext): Promise<User> {
  const user = (await context.resolveActorIdentity?.())?.user;
  if (!user) {
    throw new ToolInputError(
      "This person has no linked User, so they cannot read the System page. No change to the call can fix this.",
      { reason: "no_linked_user" },
    );
  }
  return user;
}

export const agentSystemRead = {
  exposure: "deferred" as const,
  source: SYSTEM_TOOL_SOURCE,
  viewer: systemToolViewer,
};
