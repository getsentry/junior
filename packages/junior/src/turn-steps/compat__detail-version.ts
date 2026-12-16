import { touchThreadDetail } from "@/threads/sql/detail-version";
import type { EngineContext } from "@/core/engine-context";
import type { AdvanceTurnOptions } from "@/core/turn/advance";

type WithStepContext = NonNullable<AdvanceTurnOptions["withStepContext"]>;

export function compat__touchDetailAfterStep(
  { executor }: Pick<EngineContext, "executor">,
  withStepContext: WithStepContext,
): WithStepContext {
  return (turn, run) =>
    withStepContext(turn, async () => {
      const result = await run();
      await touchThreadDetail(executor.db(), [turn.conversationId]);
      return result;
    });
}
