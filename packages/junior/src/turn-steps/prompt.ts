import { artifactCommentsInput } from "@/turn-steps/artifact-comments";
import type { BotNames } from "@/chat/bot-name";
import type { Platform, Source } from "@sentry/junior-plugin-api";
import type { BotConfig } from "@/chat/config";
import { instructionActorFor } from "@/chat/agent/prompt";
import { resolveThreadPrivacy } from "@/chat/thread-privacy";
import type { ThreadPrivacy } from "@/records/thread-values";
import {
  isPersonSource,
  steeredInputNamesAuthor,
} from "@/threads/kind-behavior";
import { parentTaskText } from "@/turn-records/parent-task";
import { readTurnModelId } from "@/turn-records/turn-model";
import { readAgentConfig } from "@/threads/sql/agent-config";
import { resolveRootVisibility } from "@/threads/sql/privacy";
import { renderCurrentInstruction } from "@/chat/current-instruction";
import { renderEventTaskBatch } from "@/chat/events/delivery/notification";
import { renderTaskInput } from "@/chat/task-input";
import { authorizationCompletedText } from "@/threads/pi-messages";
import { readSystemPromptFiles, type SystemPromptFiles } from "@/chat/prompt";
import { buildDeploymentSystemPrompt } from "@/chat/system-prompt";
import type { PromptMode } from "@/chat/system-prompt-rules";
import type { EngineContext } from "@/core/engine-context";
import type { ModelSettings } from "@/core/model/client";
import {
  definePromptLayout,
  fragment,
  inputs,
  type InputBatch,
  type InputPrompt,
  type PromptLayout,
} from "@/core/prompt/layout";
import type { UnreadInput } from "@/core/turn/inbox";
import type { ClaimedTurn } from "@/core/turn/state";
import { parseAuthWaitReason } from "./auth-gate";
import { agentsInstructionsFragment } from "./agents-instructions";
import { capabilitySectionsFragment } from "./capability-sections";
import { loadForkPromptLocation } from "@/threads/fork-prompt";
import { stepInputsLoader, type StepInputs } from "./input-files";
import {
  turnInputPayloadSchema,
  type TurnInputPayload,
} from "@/turn-records/input-payload";
import {
  findTurnRequesterSource,
  inputProvenance,
  isInstructionInput,
} from "@/turn-records/requester";
import { threadContextFragment } from "./thread-context";
import { answerReminderFragment } from "./turn-answer";
import { turnContextFragment, type TurnContextDeps } from "./turn-context";
import { readTurnThread } from "@/turn-records/turn-behavior";
import { turnPromptPlatform } from "./turn-prompt-platform";
import { inputSource } from "@/turn-records/input-source";

function inputText(
  payload: TurnInputPayload,
  source: Source,
  steered: boolean,
): string {
  const { text, actor, parentMessage } = payload;
  if (parentMessage) {
    return parentTaskText({
      agentType: parentMessage.agentType,
      fork: parentMessage.fork,
      text,
    });
  }
  if (!isInstructionInput(source)) {
    return text;
  }
  if (!isPersonSource(source)) {
    return renderCurrentInstruction(text);
  }
  const author = instructionActorFor(
    actor,
    source.kind === "slack" ? source.messageTs : undefined,
  );
  if (author && steered && !steeredInputNamesAuthor(source.kind)) {
    const { authorName: _name, ...bare } = author;
    return renderCurrentInstruction(text, bare);
  }
  return renderCurrentInstruction(text, author);
}

function promptTexts(
  input: UnreadInput,
  { steered, switchedEvents }: Pick<StepInputs, "steered" | "switchedEvents">,
): string[] {
  const payload = turnInputPayloadSchema.parse(input.payload);
  const source = inputSource(input.source);
  const switched = switchedEvents.get(input.inputId);
  if (switched && source.kind === "event") {
    return [
      renderTaskInput({
        ...switched,
        event: source.eventType,
        source: source.namespace,
      }),
    ];
  }
  if (payload.runtimeInput) return [payload.runtimeInput.text];
  const text = () => inputText(payload, source, steered);
  if (!payload.artifactComments) return [text()];
  const comments = artifactCommentsInput(payload.artifactComments).text;
  return payload.text.trim() ? [text(), comments] : [comments];
}

function promptProvenance(input: UnreadInput) {
  return inputProvenance({
    payload: turnInputPayloadSchema.parse(input.payload),
    source: inputSource(input.source),
  });
}

function inputParts(input: UnreadInput, step: StepInputs) {
  return [
    ...promptTexts(input, step),
    ...(step.invokedSkills.get(input.inputId) ?? []),
  ].map((text) => ({ type: "text" as const, text }));
}

function formatInput(input: UnreadInput, value: StepInputs): InputPrompt {
  return {
    message: {
      role: "user",
      content: [
        ...inputParts(input, value),
        ...(value.files.get(input.inputId) ?? []),
      ],
    },
    provenance: promptProvenance(input),
  };
}

const isEventTask = (input: UnreadInput) =>
  Boolean(turnInputPayloadSchema.parse(input.payload).eventTask);

function eventTaskText(
  events: readonly UnreadInput[],
  switchedEvents: StepInputs["switchedEvents"],
): string {
  return renderEventTaskBatch(
    events.map((input) => {
      const { eventTask } = turnInputPayloadSchema.parse(input.payload);
      const source = inputSource(input.source);
      if (!eventTask || source.kind !== "event") {
        throw new Error(`Input ${input.inputId} is not a Watch Event`);
      }
      return {
        watchId: eventTask.watchId,
        facts: switchedEvents.get(input.inputId) ?? eventTask.facts,
        eventType: source.eventType,
        source: source.namespace,
      };
    }),
  );
}

const inputBatch: InputBatch<StepInputs> = {
  group: (all, { steered }) => {
    const groups = new Map<string, UnreadInput[]>();
    for (const input of all) {
      const alone =
        inputSource(input.source).kind === "slack" ||
        (steered && !isEventTask(input));
      const key = alone
        ? input.inputId
        : steered
          ? "events"
          : JSON.stringify(promptProvenance(input));
      groups.set(key, [...(groups.get(key) ?? []), input]);
    }
    return [...groups.values()];
  },
  format: (group, value) => {
    const [first] = group;
    if (!first) throw new Error("An input batch has no input");
    const events = group.filter(isEventTask);
    const taskBatch = events.length > 1;
    return {
      message: {
        role: "user",
        content: [
          ...(taskBatch
            ? [
                {
                  type: "text" as const,
                  text: eventTaskText(events, value.switchedEvents),
                },
              ]
            : []),
          ...group
            .filter((input) => !taskBatch || !events.includes(input))
            .flatMap((input) => inputParts(input, value)),
          ...group.flatMap((input) => value.files.get(input.inputId) ?? []),
        ],
      },
      provenance: promptProvenance(first),
    };
  },
};

function resumeNoteText(reason: string): string {
  const signIn = parseAuthWaitReason(reason);
  return signIn
    ? authorizationCompletedText(signIn)
    : `The wait on ${reason} cleared. Continue the work that waited for it.`;
}

const resumeNote = fragment("resume-note", {
  enabled: ({ turn }) => turn.resumedFrom.length > 0,
  format: (_, { turn }) => ({
    role: "user" as const,
    content: [
      {
        type: "text" as const,
        text: turn.resumedFrom.map(resumeNoteText).join("\n\n"),
      },
    ],
  }),
});

type TurnPromptLayouts = Readonly<
  Record<Platform, Readonly<Record<PromptMode, PromptLayout>>>
>;

async function platformPromptLayout(
  deps: TurnContextDeps,
  platform: Platform,
  mode: PromptMode,
  bot: BotNames,
  files: SystemPromptFiles | undefined,
): Promise<PromptLayout> {
  return definePromptLayout({
    systemPrompt: [
      {
        name: "deployment",
        text: await buildDeploymentSystemPrompt(
          deps.app,
          platform,
          mode,
          bot,
          files,
        ),
      },
    ],
    messages: [
      answerReminderFragment(deps),
      capabilitySectionsFragment(deps.app),
      resumeNote,
      turnContextFragment(deps),
      agentsInstructionsFragment(deps.app),
      ...(platform === "slack" ? [threadContextFragment(deps, bot.name)] : []),
      inputs({
        loader: stepInputsLoader(deps),
        format: formatInput,
        batch: inputBatch,
      }),
    ],
  });
}

async function platformPromptLayouts(
  deps: TurnContextDeps,
  platform: Platform,
  bot: BotNames,
  files: SystemPromptFiles | undefined,
): Promise<Record<PromptMode, PromptLayout>> {
  const layout = (mode: PromptMode) =>
    platformPromptLayout(deps, platform, mode, bot, files);
  return {
    conversation: await layout("conversation"),
    thread: await layout("thread"),
    automation: await layout("automation"),
    child_agent: await layout("child_agent"),
    lead: await layout("lead"),
  };
}

export async function buildTurnPromptLayouts(
  deps: TurnContextDeps,
  bot: BotNames,
): Promise<TurnPromptLayouts> {
  const files = deps.app.builtSystemPrompts
    ? undefined
    : readSystemPromptFiles(deps.app.paths.home);
  const [slack, local] = await Promise.all([
    platformPromptLayouts(deps, "slack", bot, files),
    platformPromptLayouts(deps, "local", bot, files),
  ]);
  return { slack, local };
}

export function turnPromptLayout(
  { executor }: Pick<EngineContext, "executor">,
  layouts: TurnPromptLayouts,
) {
  return async (turn: ClaimedTurn): Promise<PromptLayout> => {
    const source = await findTurnRequesterSource({ executor }, turn);
    const { location, behavior } = await readTurnThread({ executor }, turn, {
      source,
    });
    const mode = behavior.promptMode;
    const forkLocation = await loadForkPromptLocation(
      executor,
      turn.threadId,
      mode,
    );
    return layouts[forkLocation ? "slack" : turnPromptPlatform(location, mode)][
      mode
    ];
  };
}

export function turnModelSettings({
  executor,
  bot,
}: Pick<EngineContext, "executor"> & { bot: BotConfig }) {
  return async (turn: ClaimedTurn): Promise<ModelSettings> => ({
    id: await readTurnModelId({ executor }, bot, turn.threadId),
    reasoning:
      (await readAgentConfig({ sql: executor }, turn.threadId))
        ?.reasoningLevel ?? bot.reasoningLevel,
    recordContent: (await threadPrivacy(executor, turn.threadId)) === "public",
    refusalFallbackId: bot.refusalFallbackModelId ?? null,
  });
}

export async function threadPrivacy(
  executor: EngineContext["executor"],
  threadId: string,
): Promise<ThreadPrivacy> {
  const { visibility } = await resolveRootVisibility(executor, threadId);
  return resolveThreadPrivacy({ visibility: visibility ?? undefined });
}
