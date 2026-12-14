/** Own the agent tool fields that the System operations share. */
import type { User } from "@sentry/junior-plugin-api";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";

// The searchTools group of the System tools.
const SYSTEM_TOOL_SOURCE = {
  id: "system",
  description:
    "Read this deployment's own numbers from the System page: daily usage counters, prompt cache health, and cache warming savings.",
} as const;

// REST serves these reads to any signed-in User, so the agent tool needs the
// requester's linked User too.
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

/** Every System agent tool is deferred and reads as the Turn's requester. */
export const agentSystemRead = {
  exposure: "deferred" as const,
  source: SYSTEM_TOOL_SOURCE,
  viewer: systemToolViewer,
};
