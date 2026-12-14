import type { AppContext } from "@/app/context-types";
import {
  attachmentContentParts,
  type UserContentPart,
} from "@/chat/agent/prompt";
import type { AgentAttachment } from "@/chat/agent/types";
import {
  loadInputAttachments,
  type ModelImageCount,
} from "@/chat/attachments/model-input";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { completeText } from "@/chat/core-model";
import { hydrateThreadMessages } from "@/threads/messages";
import { rehydrateAttachmentFetchers } from "@/chat/slack/attachment-fetchers";
import { listSlackThreadReplies } from "@/chat/slack/channel";
import { downloadPrivateSlackFile } from "@/chat/slack/client";
import { loadThreadVisionCache } from "@/chat/slack/vision-cache";
import {
  canReadImages,
  countPotentialImageAttachments,
  createVisionContextService,
  hasPotentialImageAttachment,
} from "@/chat/slack/vision-context";
import type { EventTaskFacts } from "@/chat/events/watch-creator";
import { coerceThreadState } from "@/chat/state/thread";
import type { EngineContext } from "@/core/engine-context";
import { loader, type Loader } from "@/core/prompt/layout";
import type { UnreadInput } from "@/core/turn/inbox";
import { turnInputPayloadSchema, type SlackFile } from "./input-payload";
import { inputSource } from "./input-source";
import { loadInvokedSkills } from "./skills";
import { readsSteeredInputs } from "./steered-inputs";
import { findStepToolPlan } from "./tool-plan";

const INPUT_FILES_TIMEOUT_MS = 120_000;

export type InputFiles = ReadonlyMap<string, UserContentPart[]>;

export type StepInputs = {
  files: InputFiles;
  invokedSkills: ReadonlyMap<string, string[]>;
  steered: boolean;
  switchedEvents: ReadonlyMap<string, EventTaskFacts>;
};

export function stepInputsLoader(
  deps: Pick<EngineContext, "executor"> & {
    app: AppContext;
    attachmentStorage?: AttachmentStorage | undefined;
  },
): Loader<StepInputs> {
  const { app, attachmentStorage } = deps;
  const { bot } = app.config;
  const vision = createVisionContextService(app, {
    attachmentStorage,
    bot,
    completeText,
    downloadFile: (url) => downloadPrivateSlackFile(app, url),
    listSlackThreadReplies: (input) => listSlackThreadReplies(app, input),
  });
  return loader(
    "input-files",
    async (ctx) => {
      const { turn, inputs } = ctx;
      const files = new Map<string, UserContentPart[]>();
      const modelImages: ModelImageCount = { used: 0 };
      /* oxlint-disable no-await-in-loop -- Main resolves a Turn's files in order. */
      for (const input of inputs) {
        const payload = turnInputPayloadSchema.parse(input.payload);
        if (payload.slackFiles) {
          files.set(
            input.inputId,
            await slackFileParts(input, payload.slackFiles, {
              conversationId: turn.conversationId,
              turnId: turn.turnId,
              modelImages,
              actorId:
                payload.actor.platform === "system"
                  ? undefined
                  : payload.actor.userId,
            }),
          );
        } else if (payload.storedAttachments) {
          if (!attachmentStorage) {
            throw new Error("Attachment storage is unavailable.");
          }
          files.set(
            input.inputId,
            attachmentContentParts({
              omittedImageAttachmentCount: 0,
              userAttachments: await loadInputAttachments(app, {
                attachments: payload.storedAttachments,
                conversationId: turn.conversationId,
                modelImages,
                storage: attachmentStorage,
              }),
            }),
          );
        }
      }
      /* oxlint-enable no-await-in-loop */
      const [invokedSkills, steered] = await Promise.all([
        loadInvokedSkills(app, turn, inputs),
        readsSteeredInputs(deps, ctx),
      ]);
      return {
        files,
        invokedSkills,
        steered,
        switchedEvents:
          findStepToolPlan(app, turn)?.switchedEvents ?? new Map(),
      };
    },
    { timeoutMs: INPUT_FILES_TIMEOUT_MS },
  );

  async function slackFileParts(
    input: UnreadInput,
    slackFiles: SlackFile[],
    context: {
      conversationId: string;
      turnId: string;
      modelImages: ModelImageCount;
      actorId: string | undefined;
    },
  ): Promise<UserContentPart[]> {
    const attachments = slackFiles.map((file) =>
      app.slackAdapter().rehydrateAttachment(file),
    );
    rehydrateAttachmentFetchers(app, { attachments });
    const source = inputSource(input.source);
    const slack = source.kind === "slack" ? source : undefined;
    const conversation = coerceThreadState(undefined);
    conversation.vision = await loadThreadVisionCache(
      app,
      context.conversationId,
    );
    await hydrateThreadMessages(app, {
      conversation,
      conversationId: context.conversationId,
    });
    const userAttachments: AgentAttachment[] = (
      await vision.resolveUserAttachments(attachments, {
        conversationId: context.conversationId,
        ...(context.actorId ? { actorId: context.actorId } : undefined),
        runId: context.turnId,
        conversation,
        modelImages: context.modelImages,
        ...(slack
          ? {
              channelId: slack.channelId,
              ...(slack.messageTs ? { messageTs: slack.messageTs } : undefined),
            }
          : undefined),
      })
    ).map(({ attachmentId, filename, ...attachment }) => ({
      ...attachment,
      ...(attachmentId ? { attachmentId } : undefined),
      ...(filename ? { filename } : undefined),
    }));
    return attachmentContentParts({
      omittedImageAttachmentCount:
        !canReadImages(bot) && hasPotentialImageAttachment(attachments)
          ? countPotentialImageAttachments(attachments)
          : 0,
      userAttachments,
    });
  }
}
