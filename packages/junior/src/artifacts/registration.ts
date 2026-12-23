import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { BaseContext } from "@/base-context";
import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { CoreRegistration } from "@/chat/plugin-hooks/core-registration";
import { createArtifactDraftBuilds } from "./draft-builds";
import { saveArtifactDrafts } from "./drafts";

export function artifactsRegistration(
  app: ObjectCardsContext &
    Pick<BaseContext, "config" | "sql"> &
    Pick<PluginsContext, "coreRegistrations"> & {
      attachmentStorage: Pick<AttachmentStorage, "put">;
    },
): CoreRegistration {
  return {
    manifest: {
      name: "artifacts",
      displayName: "Artifacts",
      description: "Small web pages and apps with their own URL",
    },
    coreHooks: {
      turnStep({ sandbox, threadId }) {
        const builds = createArtifactDraftBuilds(app, {
          sandbox,
          storage: app.attachmentStorage,
          threadId,
        });
        return {
          afterReply: async () =>
            await saveArtifactDrafts(app, threadId, sandbox),
          afterToolCall: builds.afterToolCall,
          close: builds.settle,
        };
      },
    },
  };
}
