import { describe, expect, it } from "vitest";
import { vimeoSettings } from "../src/settings";
import { vimeoReplaceFileTool } from "../src/tools/replace-file";
import { vimeoSetThumbnailTool } from "../src/tools/set-thumbnail";
import { vimeoUploadTool } from "../src/tools/upload";

describe("Vimeo Guardian facts", () => {
  it("counts an upload to a folder as world", async () => {
    const tool = vimeoUploadTool(vimeoSettings({}));
    await expect(
      tool.guardian?.(
        { path: "/tmp/demo.mp4", folder: "123", title: "Demo" } as never,
        {} as never,
      ),
    ).resolves.toEqual({ target: "Vimeo folder 123", audience: "world" });
  });

  it.each([
    ["replaceFile", vimeoReplaceFileTool, { path: "/tmp/demo.mp4" }],
    ["setThumbnail", vimeoSetThumbnailTool, { path: "/tmp/poster.png" }],
  ])("counts %s of a video as world", async (_name, tool, input) => {
    await expect(
      tool.guardian?.({ video_id: "456", ...input } as never, {} as never),
    ).resolves.toEqual({ target: "Vimeo video 456", audience: "world" });
  });
});
