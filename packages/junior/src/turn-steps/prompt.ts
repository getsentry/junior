// What the host gives core to build each step of a Turn: the prompt layout
// of the Turn's platform and Prompt mode, which puts the Turn context before
// the inputs and turns each unread input into a user message with authority
// for its Actor, and the Turn's model settings. The host gives the database
// and the bot settings, so this file reads no globals.
import { artifactCommentsInput } from "@/artifacts/comments";
import type { BotNames } from "@/chat/bot-name";
import type { Platform, Source } from "@sentry/junior-plugin-api";
import type { BotConfig } from "@/chat/config";
import { instructionActorFor } from "@/chat/agent/prompt";
import {
  resolveThreadPrivacy,
  type ThreadPrivacy,
} from "@/chat/thread-privacy";
import {
  isPersonSource,
  steeredInputNamesAuthor,
} from "@/threads/kind-behavior";
import { parentTaskText } from "@/chat/child-agents/parent-message";
import { readAgentConfig } from "@/threads/agent-config";
import { resolveRootVisibility } from "@/threads/sql/privacy";
import { renderCurrentInstruction } from "@/chat/current-instruction";
import { renderEventTaskBatch } from "@/chat/events/notification";
import { renderTaskInput } from "@/chat/task-input";
import { authorizationCompletedText } from "@/chat/pi/thread-events";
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
import { turnInputPayloadSchema, type TurnInputPayload } from "./input-payload";
import {
  findTurnRequesterSource,
  inputProvenance,
  isInstructionInput,
} from "./requester";
import { threadContextFragment } from "./thread-context";
import { answerReminderFragment } from "./turn-answer";
import { turnContextFragment, type TurnContextDeps } from "./turn-context";
import { readTurnThread, turnPromptPlatform } from "./turn-behavior";
import { inputSource } from "./input-source";

// Main's rendering of each Source's input: a person's text goes in
// `<current-instruction>` with its author, and other input, such as an
// Event's or an Automation's, stays as ingress rendered it. Main's local CLI
// names no author, and main's Slack steering names no author name.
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

// An input's prompt text parts. A web message's artifact comments are their
// own part after its text, as main renders them, and a message with only
// comments has no `<current-instruction>`. An Event that the step switched
// the sandbox for shows the outcome.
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

// The text parts of an input, then the `<invoked-skill>` of each skill that
// it invokes. Main's prompt parts of its files follow them.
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

// Main's one `<task>` for two or more Watch Events of a Turn.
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

// Main's batch that starts a Turn, such as a parent's messages, a child's
// message and result, or one person's web messages, is one user message:
// each input's parts, then their files. Two or more Watch Events are
// one `<task>` part first. Main steers each Slack message and each input of
// a running Turn in as its own message, and a batch has one Actor.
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

// A cleared sign-in gets main's note that the authorization completed. Any
// other reason gets a neutral note.
function resumeNoteText(reason: string): string {
  const signIn = parseAuthWaitReason(reason);
  return signIn
    ? authorizationCompletedText(signIn)
    : `The wait on ${reason} cleared. Continue the work that waited for it.`;
}

// The step after a Turn's wait cleared can follow other Turns' replies, so
// the model gets a note to answer. It is committed like other fragments.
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

/** The prompt layout of each platform and Prompt mode of core Turns. */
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
      // Main's reminder follows the reply that it answers.
      answerReminderFragment(deps),
      capabilitySectionsFragment(deps.app),
      resumeNote,
      turnContextFragment(deps),
      agentsInstructionsFragment(deps.app),
      // Main shows thread context only in a Slack thread.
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

/**
 * Builds the host's prompt layouts once, one for each platform and Prompt
 * mode: main's deployment system prompt, then after the history the changed
 * capability sections, the Turn context and the unread inputs. Every Turn of
 * a Conversation gets the same system prompt, as on main.
 */
export async function buildTurnPromptLayouts(
  deps: TurnContextDeps,
  bot: BotNames,
): Promise<TurnPromptLayouts> {
  // With no build, every layout reads the same files, so they are read once.
  const files = deps.app.builtSystemPrompts
    ? undefined
    : readSystemPromptFiles(deps.app.paths.home);
  const [slack, local] = await Promise.all([
    platformPromptLayouts(deps, "slack", bot, files),
    platformPromptLayouts(deps, "local", bot, files),
  ]);
  return { slack, local };
}

/**
 * Gives the prompt layout of a claimed Turn: the layout of the Prompt mode
 * that main gives the Turn, on the platform that main's rule picks. It only
 * picks one of `layouts`.
 */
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
      turn.conversationId,
      mode,
    );
    return layouts[forkLocation ? "slack" : turnPromptPlatform(location, mode)][
      mode
    ];
  };
}

/**
 * Gives the model settings of a claimed Turn: `bot`'s model, the child
 * agent's own reasoning level when it has one, recording
 * content only for a public Conversation. It reads `bot` at each step, so a
 * later change applies.
 */
export function turnModelSettings({
  executor,
  bot,
}: Pick<EngineContext, "executor"> & { bot: BotConfig }) {
  return async (turn: ClaimedTurn): Promise<ModelSettings> => ({
    id: bot.modelId,
    // As main (child-agents/parent-message.ts childAgentTurnOptions), each
    // Turn of a child agent keeps the reasoning level it started with.
    reasoning:
      (await readAgentConfig({ sql: executor }, turn.conversationId))
        ?.reasoningLevel ?? bot.reasoningLevel,
    recordContent:
      (await threadPrivacy(executor, turn.conversationId)) === "public",
    refusalFallbackId: bot.refusalFallbackModelId ?? null,
  });
}

/** Gives a Conversation's privacy from its root's stored visibility. */
export async function threadPrivacy(
  executor: EngineContext["executor"],
  conversationId: string,
): Promise<ThreadPrivacy> {
  const { visibility } = await resolveRootVisibility(executor, conversationId);
  return resolveThreadPrivacy({ visibility: visibility ?? undefined });
}
