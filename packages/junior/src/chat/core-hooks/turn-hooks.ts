import type { ToolCall } from "@earendil-works/pi-ai";
import type { Source } from "@sentry/junior-plugin-api";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import type { ToolResult } from "@/core/tool";
import type { TurnInputRecord } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { mapBounded } from "@/fan-out";
import type { AutomatedTurnLimitNotice } from "@/threads/automated-turn-limit";
import type { HostEngineContext } from "@/turn-records/scheduling";

export interface TurnProgress {
  afterCall(call: ToolCall, result: ToolResult): Promise<ToolResult>;
  afterScriptCall(call: ToolCall, result: ToolResult): Promise<void>;
  compacting(): void;
  release(): Promise<void>;
}

export interface TurnHookStep {
  engineCtx: HostEngineContext;
  inputs: readonly Pick<TurnInputRecord, "inputId" | "payload" | "source">[];
  turn: ClaimedTurn;
}

export interface TurnHooks {
  afterInputsTaken?(step: TurnHookStep): Promise<void>;
  beforeInputsTaken?(step: TurnHookStep): Promise<void>;
  ended?(turn: { threadId: string }): Promise<void>;
  inputsDropped?(
    inputs: readonly Pick<TurnInputRecord, "payload" | "source">[],
  ): Promise<void>;
  limitReached?(limit: {
    notice: AutomatedTurnLimitNotice;
    source: Source | undefined;
    threadId: string;
  }): Promise<void>;
  progress?(step: TurnHookStep): Promise<TurnProgress>;
  stepStarted?(step: TurnHookStep): Promise<void>;
  waiting?(wait: {
    engineCtx: HostEngineContext;
    threadId: string;
  }): Promise<void>;
  withSource?<T>(
    source: Source | undefined,
    task: () => Promise<T>,
  ): Promise<T>;
}

function turnHooks(app: CoreHooksContext): TurnHooks[] {
  return app.coreRegistrations.flatMap(
    ({ coreHooks }) => coreHooks?.turns ?? [],
  );
}

export async function runTurnHooks(
  app: CoreHooksContext,
  run: (hooks: TurnHooks) => Promise<void> | undefined,
): Promise<void> {
  await mapBounded(turnHooks(app), async (hooks) => await run(hooks));
}

export async function withTurnSource<T>(
  app: CoreHooksContext,
  source: Source | undefined,
  task: () => Promise<T>,
): Promise<T> {
  return await turnHooks(app).reduce<() => Promise<T>>(
    (inner, { withSource }) =>
      withSource ? () => withSource(source, inner) : inner,
    task,
  )();
}

export async function startTurnProgress(
  app: CoreHooksContext,
  step: TurnHookStep,
): Promise<TurnProgress> {
  const shown = (
    await mapBounded(
      turnHooks(app),
      async (hooks) => await hooks.progress?.(step),
    )
  ).filter((progress) => progress !== undefined);
  return {
    afterCall: (call, result) =>
      shown.reduce(
        async (previous, progress) =>
          await progress.afterCall(call, await previous),
        Promise.resolve(result),
      ),
    async afterScriptCall(call, result) {
      await mapBounded(shown, (progress) =>
        progress.afterScriptCall(call, result),
      );
    },
    compacting() {
      for (const progress of shown) progress.compacting();
    },
    async release() {
      await mapBounded(shown, (progress) => progress.release());
    },
  };
}
