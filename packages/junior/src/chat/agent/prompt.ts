import type { BaseContext } from "@/base-context";
import { getPluginUserPromptContributions } from "@/chat/plugin-hooks/prompt";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import { readUserCustomization } from "@/chat/identities/customization";
import { isUserActor, type Actor } from "@/chat/actor";
import { findActorTimezone } from "@/chat/identities/timezone";
import type { PluginTurnContext } from "@/chat/plugins/prompt";
import { renderTag } from "@sentry/junior-plugin-api";
import { isVisionImageMediaType } from "@/chat/attachments/media";
import type { AgentInstructionActor } from "@/chat/agent/types";
import type { AgentAttachment } from "@/chat/attachments/agent-attachment";

export type UserContentPart =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export type PromptHookContext = Parameters<
  typeof getPluginUserPromptContributions
>[1]["context"];

export function instructionActorFor(
  actor: Actor,
  slackTs?: string,
): AgentInstructionActor | undefined {
  if (!isUserActor(actor)) return undefined;
  const authorName = actor.fullName ?? actor.userName;
  return {
    authorId: actor.userId,
    ...(authorName ? { authorName } : undefined),
    ...(slackTs ? { slackTs } : undefined),
  };
}

function buildOmittedImageAttachmentNotice(count: number): string {
  return renderTag("omitted-image-attachments", {}, [
    `count: ${count}`,
    "Slack included image attachments with this turn, but this runtime cannot analyze images because no vision model is configured.",
    "Do not claim that no image was attached.",
    "If the user asks about image contents, explain that image analysis is unavailable in this runtime and continue with any text or non-image files that are still available.",
  ]);
}

export function attachmentContentParts(args: {
  omittedImageAttachmentCount: number;
  userAttachments?: readonly AgentAttachment[] | undefined;
}): UserContentPart[] {
  const userContentParts: UserContentPart[] = [];
  if (args.omittedImageAttachmentCount > 0) {
    const omittedImagesNotice = buildOmittedImageAttachmentNotice(
      args.omittedImageAttachmentCount,
    );
    userContentParts.push({ type: "text", text: omittedImagesNotice });
  }

  for (const attachment of args.userAttachments ?? []) {
    if (attachment.promptText) {
      userContentParts.push({
        type: "text",
        text: attachment.promptText,
      });
      continue;
    }

    if (attachment.attachmentId) {
      userContentParts.push({
        type: "text",
        text: `Stored attachment: ${JSON.stringify({ attachment_id: attachment.attachmentId, filename: attachment.filename, media_type: attachment.mediaType })}. Use loadAttachment to access the original file.`,
      });
    }

    if (isVisionImageMediaType(attachment.mediaType)) {
      if (!attachment.data) {
        throw new Error("Image attachment is missing image data");
      }
      userContentParts.push({
        type: "image",
        data: attachment.data.toString("base64"),
        mimeType: attachment.mediaType,
      });
      continue;
    }

    throw new Error("Non-image attachment is missing its prompt text");
  }

  return userContentParts;
}

export async function loadUserCustomization(
  app: Pick<BaseContext, "config" | "sql">,
  context: Pick<PromptHookContext, "resolveActorIdentity">,
): Promise<string | undefined> {
  if (!isExperimentalFeatureEnabled(app, "user-customization"))
    return undefined;
  const user = (await context.resolveActorIdentity?.())?.user;
  return user ? await readUserCustomization(app, user.id) : undefined;
}

export async function loadAskerTimezone(
  app: Pick<BaseContext, "config" | "sql">,
  actor: Actor | undefined,
  context: Pick<PromptHookContext, "resolveActorIdentity">,
): Promise<string | undefined> {
  return await findActorTimezone({
    actor,
    db: app.sql.db(),
    nowMs: Date.now(),
    resolveUserId: async () =>
      (await context.resolveActorIdentity?.())?.user?.id,
  });
}

export function userCustomizationTurnContext(text: string): PluginTurnContext {
  return {
    pluginName: "junior",
    kind: "user_customization",
    version: 1,
    content: { text },
    loadedAtMs: Date.now(),
  };
}
