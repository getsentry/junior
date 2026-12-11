import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { createWebFetchTool } from "@/chat/tools/web/fetch-tool";
import { mswServer } from "../msw/server";

const PNG_BYTES = Buffer.from("png-bytes");

// Every hostname resolves to one public address. MSW answers the requests.
const lookup = async () => [{ address: "93.184.216.34", family: 4 }];

function servePng(url: string) {
  mswServer.use(
    http.get(
      url,
      () =>
        new HttpResponse(PNG_BYTES, {
          headers: { "content-type": "image/png" },
        }),
    ),
  );
}

describe("web fetch tool", () => {
  it("follows redirects and extracts readable page text", async () => {
    mswServer.use(
      http.get(
        "https://example.com/old",
        () =>
          new HttpResponse(null, {
            status: 301,
            headers: { location: "/article" },
          }),
      ),
      http.get("https://example.com/article", () =>
        HttpResponse.html(
          "<html><head><title>Hello page</title></head><body><p>hello</p></body></html>",
        ),
      ),
    );

    const tool = createWebFetchTool({}, { lookup });
    const result = await tool.execute!({ url: "https://example.com/old" }, {});

    expect(result).toMatchObject({
      title: "Hello page",
      content: expect.stringContaining("hello"),
      truncated: false,
    });
  });

  it("writes fetched images to generated artifact paths", async () => {
    servePng("https://example.com/logo.png");
    const writeGeneratedFiles = vi.fn(async () => [
      {
        bytes: PNG_BYTES.byteLength,
        filename: "logo.png",
        mimeType: "image/png",
        path: "/tmp/jr/gen/0123456789ab/logo.png",
      },
    ]);

    const tool = createWebFetchTool(
      { writeGeneratedFiles },
      { canSendFilesToActiveConversation: true, lookup },
    );
    const execute = tool.execute!;
    const result = await execute({ url: "https://example.com/logo.png" }, {});

    expect(writeGeneratedFiles).toHaveBeenCalledWith([
      {
        data: PNG_BYTES,
        filename: "logo.png",
        mimeType: "image/png",
      },
    ]);
    expect(result).toMatchObject({
      url: "https://example.com/logo.png",
      media_type: "image/png",
      images: [
        {
          bytes: PNG_BYTES.byteLength,
          filename: "logo.png",
          mimeType: "image/png",
          path: "/tmp/jr/gen/0123456789ab/logo.png",
        },
      ],
    });
    expect(JSON.stringify(result)).toContain("sendFiles");
  });

  it("does not recommend sendFiles for fetched images without file-send support", async () => {
    servePng("https://example.com/local.png");
    const writeGeneratedFiles = vi.fn(async () => [
      {
        bytes: PNG_BYTES.byteLength,
        filename: "local.png",
        mimeType: "image/png",
        path: "/tmp/jr/gen/0123456789ab/local.png",
      },
    ]);

    const tool = createWebFetchTool({ writeGeneratedFiles }, { lookup });
    const execute = tool.execute!;
    const result = await execute({ url: "https://example.com/local.png" }, {});

    expect(JSON.stringify(result)).not.toContain("sendFiles");
    expect(result).toMatchObject({
      delivery: expect.stringContaining("no file-send tool"),
    });
  });
});
