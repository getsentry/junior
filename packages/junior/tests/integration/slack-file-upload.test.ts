import { beforeEach, describe, expect, it } from "vitest";
import {
  uploadFilesToThread,
  uploadFilesToSlackThread,
} from "@/chat/slack/outbound";
import {
  filesCompleteUploadOk,
  filesGetUploadUrlOk,
} from "../fixtures/slack/factories/api";
import {
  getCapturedSlackApiCalls,
  getCapturedSlackFileUploadCalls,
  queueSlackApiResponse,
} from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";

const testApp = useAppContext();

describe("uploadFilesToSlackThread", () => {
  beforeEach(() => {
    process.env["SLACK_BOT_TOKEN"] =
      process.env["SLACK_BOT_TOKEN"] ?? "xoxb-test-token";
  });

  it("uploads multiple files and posts both to Slack external upload URLs", async () => {
    queueSlackApiResponse("files.getUploadURLExternal", {
      body: filesGetUploadUrlOk({
        fileId: "F_TEST_1",
        uploadUrl: "https://files.slack.com/upload/v1/F_TEST_1",
      }),
    });
    queueSlackApiResponse("files.getUploadURLExternal", {
      body: filesGetUploadUrlOk({
        fileId: "F_TEST_2",
        uploadUrl: "https://files.slack.com/upload/v1/F_TEST_2",
      }),
    });
    queueSlackApiResponse("files.completeUploadExternal", {
      body: filesCompleteUploadOk({
        files: [{ id: "F_TEST_1" }, { id: "F_TEST_2" }],
      }),
    });

    const files = [
      { data: Buffer.from("img1"), filename: "a.png" },
      { data: Buffer.from("img2"), filename: "b.jpg" },
    ];

    await uploadFilesToSlackThread(testApp(), {
      channelId: "C0MULTI",
      threadTs: "1700000001.000",
      files,
    });

    const uploadUrlCalls = getCapturedSlackApiCalls(
      "files.getUploadURLExternal",
    );
    expect(uploadUrlCalls).toHaveLength(2);
    expect(uploadUrlCalls[0]?.params).toMatchObject({
      filename: "a.png",
      length: String(files[0]!.data.length),
    });
    expect(uploadUrlCalls[1]?.params).toMatchObject({
      filename: "b.jpg",
      length: String(files[1]!.data.length),
    });

    const externalUploadCalls = getCapturedSlackFileUploadCalls();
    expect(externalUploadCalls).toHaveLength(2);

    const completeCalls = getCapturedSlackApiCalls(
      "files.completeUploadExternal",
    );
    expect(completeCalls).toHaveLength(1);
    expect(completeCalls[0]?.params).toMatchObject({
      channel_id: "C0MULTI",
      thread_ts: "1700000001.000",
    });
    expect(completeCalls[0]?.params["files"]).toEqual([
      { id: "F_TEST_1", title: "a.png" },
      { id: "F_TEST_2", title: "b.jpg" },
    ]);
  });

  it("treats successful upload responses without file metadata as success", async () => {
    queueSlackApiResponse("files.getUploadURLExternal", {
      body: filesGetUploadUrlOk({
        fileId: "F_NO_METADATA",
        uploadUrl: "https://files.slack.com/upload/v1/F_NO_METADATA",
      }),
    });
    queueSlackApiResponse("files.completeUploadExternal", {
      body: { ok: true },
    });

    await expect(
      uploadFilesToThread(testApp(), {
        channelId: "C0NOMETADATA",
        files: [
          {
            data: Buffer.from("image-data"),
            filename: "image.png",
          },
        ],
      }),
    ).resolves.toEqual({ files: [] });

    expect(
      getCapturedSlackApiCalls("files.completeUploadExternal"),
    ).toHaveLength(1);
  });
});
