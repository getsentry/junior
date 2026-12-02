// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. The dashboard caches a Conversation's detail by
// `detail_version`, and core's history writes do not bump it.
import { touchConversationDetail } from "@/chat/conversations/sql/detail-version";
import type { EngineContext } from "@/core/engine-context";
import type { AdvanceTurnOptions } from "@/core/turn/advance";

type WithStepContext = NonNullable<AdvanceTurnOptions["withStepContext"]>;

/**
 * Compat: wraps `withStepContext` so that each step bumps its
 * Conversation's `detail_version` after the step commits.
 */
export function compat__touchDetailAfterStep(
  { executor }: Pick<EngineContext, "executor">,
  withStepContext: WithStepContext,
): WithStepContext {
  return (turn, run) =>
    withStepContext(turn, async () => {
      const result = await run();
      await touchConversationDetail(executor.db(), [turn.conversationId]);
      return result;
    });
}
