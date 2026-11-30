import { getAppContext } from "@/app/context";
import type { Attachment } from "chat";
import { beforeEach, describe, expect, it } from "vitest";
import {
  createJuniorRuntimeServices,
  type JuniorRuntimeServices,
} from "@/chat/app/services";
import { useAppContext } from "../../fixtures/app-context";

useAppContext();

function textFile(name: string, fetchData?: () => Promise<Buffer>): Attachment {
  return {
    type: "file",
    mimeType: "text/plain",
    name,
    ...(fetchData ? { fetchData } : { data: Buffer.from(name) }),
  };
}

describe("resolveUserAttachments", () => {
  // No file is an image, so the service has no work for the vision model.
  let resolveUserAttachments: JuniorRuntimeServices["visionContext"]["resolveUserAttachments"];
  beforeEach(() => {
    resolveUserAttachments =
      createJuniorRuntimeServices(getAppContext()).visionContext
        .resolveUserAttachments;
  });

  it("gives every file a note and never inlines file bytes", async () => {
    const attachments = await resolveUserAttachments(
      [
        textFile("unstored.txt"),
        textFile("unreadable.txt", async () => {
          throw new Error("download failed");
        }),
        textFile("third.txt"),
        textFile("fourth.txt"),
      ],
      {},
    );

    // The image cap does not apply to other files, so none is dropped.
    expect(attachments.map((attachment) => attachment.filename)).toEqual([
      "unstored.txt",
      "unreadable.txt",
      "third.txt",
      "fourth.txt",
    ]);
    expect(attachments.every((attachment) => !attachment.data)).toBe(true);
    // Without storage, the agent has no attachment id to load.
    expect(attachments[0]?.promptText).toContain("could not be stored");
    expect(attachments[1]?.promptText).toContain(
      "could not download its content",
    );
  });
});
