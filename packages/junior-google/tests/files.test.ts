import { bindPluginTools } from "@sentry/junior-testing/plugin-tool";
import { PluginToolInputError } from "@sentry/junior-plugin-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { googlePlugin } from "../src/index";
import { ACCOUNT_EMAIL, stubGoogleEnv, withReadCheck } from "./fixture";

const DOC_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd";
const SHEET_ID = "1SheetIdAbCdEfGhIjKlMnOp";
const SLIDES_ID = "1SlidesIdAbCdEfGhIjKlMn";

const REQUESTER = "alice@example.com";

function docsTools(...responses: Response[]) {
  return toolsFor(REQUESTER, ...responses);
}

const SEARCH_DOC = {
  id: DOC_ID,
  mimeType: "application/vnd.google-apps.document",
  modifiedTime: "2026-10-01T10:00:00Z",
  name: "Q4 plan",
  owners: [{ emailAddress: "bob@example.com" }],
  webViewLink: `https://docs.google.com/document/d/${DOC_ID}/edit`,
};

function toolsFor(email: string | undefined, ...responses: Response[]) {
  const fetch = vi.fn();
  for (const response of responses) fetch.mockResolvedValueOnce(response);
  const sandbox = {
    root: "/sandbox",
    run: vi.fn(async () => ({ exitCode: 0, stderr: "", stdout: "" })),
    writeFile: vi.fn(async () => undefined),
  };
  const tools = bindPluginTools(googlePlugin().hooks!.tools!(), {
    egress: { fetch: withReadCheck(fetch, [DOC_ID, SHEET_ID, SLIDES_ID]) },
    sandbox,
    users: {
      resolveActor: async () => (email ? { user: { email } } : undefined),
      resolveTimezone: async () => "America/Los_Angeles",
    },
  } as never);
  return { fetch, sandbox, tools };
}

/** Slides API text with one run. */
function slidesText(content: string) {
  return { textElements: [{ textRun: { content } }] };
}

/** One Slides text box. */
function textBox(content: string, objectId?: string) {
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- Slides API field.
  return { objectId, shape: { text: slidesText(content) } };
}

function run(
  tools: ReturnType<typeof docsTools>["tools"],
  name: string,
  input: Record<string, unknown>,
) {
  const tool = tools[name];
  return tool.execute(tool.prepareArguments!(input), { toolCallId: name });
}

describe("Google Docs, Sheets, and Slides tools", () => {
  beforeEach(() => stubGoogleEnv());
  afterEach(() => vi.unstubAllEnvs());

  it("finds a Doc, reads it from a shared link, and lists its comments", async () => {
    const { fetch, tools } = docsTools(
      Response.json({ files: [SEARCH_DOC], nextPageToken: "more" }),
      Response.json({ files: [SEARCH_DOC] }),
      Response.json({
        id: DOC_ID,
        mimeType: "application/vnd.google-apps.document",
        name: "Q4 plan",
      }),
      Response.json({ revisionId: "rev-1" }),
      new Response("# Q4 plan\n\nShip it.", {
        headers: { "content-type": "text/markdown" },
      }),
      Response.json({
        id: DOC_ID,
        mimeType: "application/vnd.google-apps.document",
        name: "Q4 plan",
      }),
      Response.json({
        comments: [
          {
            author: { displayName: "Bob" },
            content: "Which quarter?",
            id: "c1",
            quotedFileContent: { value: "Ship it." },
            replies: [
              { author: { displayName: "Alice" }, content: "Q4." },
              {
                action: "resolve",
                author: { displayName: "Bob" },
                content: "",
              },
            ],
            resolved: true,
          },
        ],
        nextPageToken: "page-2",
      }),
    );

    const search = await run(tools, "searchGoogleFiles", {
      query: "Bob's plan",
      types: ["document"],
    });
    const [named, findable] = [0, 1].map(
      (call) => new URL(fetch.mock.calls[call][0].request.url),
    );
    expect(named.pathname).toBe("/drive/v3/files");
    const terms =
      "(mimeType = 'application/vnd.google-apps.document') and trashed = false and fullText contains 'Bob\\'s plan'";
    expect(named.searchParams.get("q")).toBe(
      `${terms} and ('alice@example.com' in readers or 'alice@example.com' in writers or 'alice@example.com' in owners)`,
    );
    expect(findable.searchParams.get("q")).toBe(
      `${terms} and (visibility = 'domainCanFind' or visibility = 'anyoneCanFind')`,
    );
    expect(search).toMatchObject({
      files: [{ file_id: DOC_ID, title: "Q4 plan", type: "document" }],
      truncated: true,
    });

    const link = `https://docs.google.com/document/d/${DOC_ID}/edit?resourcekey=0-key`;
    const doc = await run(tools, "readGoogleFile", { file: link });
    const [get, revision, exported] = [2, 3, 4].map(
      (index) => fetch.mock.calls[index][0],
    );
    expect(get.operation).toBe("google.drive.file.get");
    // The edit tools check this revision before they change the Doc.
    expect(revision.operation).toBe("google.docs.document.get");
    expect(exported.operation).toBe("google.drive.file.export");
    expect(new URL(exported.request.url).pathname).toBe(
      `/drive/v3/files/${DOC_ID}/export`,
    );
    // Google needs the resource key of an older Doc shared by link.
    for (const call of [get, revision, exported]) {
      expect(call.request.headers.get("X-Goog-Drive-Resource-Keys")).toBe(
        `${DOC_ID}/0-key`,
      );
    }
    expect(doc).toMatchObject({
      content: "# Q4 plan\n\nShip it.",
      file_id: DOC_ID,
      revision_id: "rev-1",
      title: "Q4 plan",
      truncated: false,
      type: "document",
    });

    const comments = await run(tools, "listGoogleFileComments", {
      file: DOC_ID,
    });
    expect(fetch.mock.calls.slice(5).map(([call]) => call.operation)).toEqual([
      "google.drive.file.get",
      "google.drive.comments.list",
    ]);
    expect(comments).toEqual({
      target: "listGoogleFileComments",
      comments: [
        {
          author: "Bob",
          comment_id: "c1",
          content: "Which quarter?",
          quoted_text: "Ship it.",
          replies: [
            { author: "Alice", content: "Q4." },
            { action: "resolve", author: "Bob", content: "" },
          ],
          resolved: true,
        },
      ],
      file_id: DOC_ID,
      next_page_token: "page-2",
    });

    // Reading needs only Drive. Before an admin enables the Docs API, the
    // text still comes back, without a revision for the edit tools.
    const noDocsApi = docsTools(
      Response.json({
        id: DOC_ID,
        mimeType: "application/vnd.google-apps.document",
        name: "Q4 plan",
      }),
      Response.json(
        {
          error: {
            details: [{ reason: "SERVICE_DISABLED" }],
            message: "Docs API has not been used",
          },
        },
        { status: 403 },
      ),
      new Response("# Q4 plan", {
        headers: { "content-type": "text/markdown" },
      }),
    );
    // A bare file id takes its type from Drive.
    const unrevised = await run(noDocsApi.tools, "readGoogleFile", {
      file: DOC_ID,
    });
    expect(unrevised).toMatchObject({ content: "# Q4 plan", type: "document" });
    expect(unrevised).not.toHaveProperty("revision_id");
  });

  it("reads a file only for a requester who can open it", async () => {
    // Each requester opens the Doc through one kind of share, or none.
    const shares: Record<string, string> = {
      "alice@example.com": "'alice@example.com' in readers",
      "carol@example.com": "visibility = 'domainWithLink'",
      "eve@other.com": "visibility = 'domainWithLink'",
      "link@other.com": "visibility = 'anyoneWithLink'",
      "page@other.com": "visibility = 'anyoneWithLink'",
    };
    const readAs = (email: string | undefined, metadata = SEARCH_DOC) => {
      const fetch = vi.fn(
        async (call: { operation: string; request: Request }) => {
          const url = new URL(call.request.url);
          const query = url.searchParams.get("q");
          if (query !== null) {
            const share = email ? shares[email] : undefined;
            const found = !!share && query.includes(share);
            // Many files share a common name, so Drive can list this one
            // on a later page.
            if (found && email === "page@other.com") {
              return url.searchParams.get("pageToken") === "p2"
                ? Response.json({ files: [{ id: DOC_ID }] })
                : Response.json({
                    files: [{ id: "1OtHeRfIlEiDxyz" }],
                    nextPageToken: "p2",
                  });
            }
            return Response.json({ files: found ? [{ id: DOC_ID }] : [] });
          }
          if (call.operation === "google.drive.file.get") {
            return Response.json(metadata);
          }
          if (call.operation === "google.docs.document.get") {
            return Response.json({ revisionId: "rev-1" });
          }
          return new Response("# Q4 plan", {
            headers: { "content-type": "text/markdown" },
          });
        },
      );
      const tools = bindPluginTools(googlePlugin().hooks!.tools!(), {
        egress: { fetch },
        users: {
          resolveActor: async () => (email ? { user: { email } } : undefined),
          resolveTimezone: async () => "America/Los_Angeles",
        },
      } as never);
      return {
        fetch,
        read: (file: string = DOC_ID) => run(tools, "readGoogleFile", { file }),
      };
    };

    for (const email of [
      "alice@example.com",
      "carol@example.com",
      "link@other.com",
      "page@other.com",
    ]) {
      await expect(readAs(email).read()).resolves.toMatchObject({
        content: "# Q4 plan",
      });
    }
    // Drive lists an older Doc shared by link only with its resource key.
    const keyed = readAs("link@other.com");
    await expect(
      keyed.read(
        `https://docs.google.com/document/d/${DOC_ID}/edit?resourcekey=0-key`,
      ),
    ).resolves.toMatchObject({ content: "# Q4 plan" });
    const lists = keyed.fetch.mock.calls
      .map(([call]) => call)
      .filter((call) => call.operation === "google.drive.files.list");
    expect(lists.length).toBeGreaterThan(0);
    for (const call of lists) {
      expect(call.request.headers.get("X-Goog-Drive-Resource-Keys")).toBe(
        `${DOC_ID}/0-key`,
      );
    }
    // A domain share opens the Doc only for the domain that owns it. A share
    // with a group names nobody, so it does not count.
    for (const email of ["eve@other.com", "eng-member@example.com"]) {
      const { fetch, read } = readAs(email);
      await expect(read()).rejects.toThrow(
        `Only people who can open this file can ask you to read it, and ${email} cannot.`,
      );
      expect(fetch.mock.calls.map(([call]) => call.operation)).not.toContain(
        "google.drive.file.export",
      );
    }
    await expect(readAs(undefined).read()).rejects.toThrow(
      "The requester's email is unknown",
    );
    // Errors before the requester check say nothing about the file, not
    // even its type.
    const pdf = { ...SEARCH_DOC, mimeType: "application/pdf" };
    for (const email of ["eve@other.com", undefined]) {
      const error: Error = await readAs(email, pdf)
        .read()
        .catch((caught: Error) => caught);
      expect(error.message).not.toMatch(/Q4 plan|application\/pdf/);
    }
  });

  it("searches only with the requester's terms", async () => {
    const unknown = toolsFor(undefined);
    await expect(
      run(unknown.tools, "searchGoogleFiles", { query: "plan" }),
    ).rejects.toThrow("paste a link");
    // Without the requester's email, Junior never searches.
    expect(unknown.fetch).not.toHaveBeenCalled();
    // Domain-findable files are not findable for someone outside the company.
    const outside = toolsFor("eve@other.com");
    await expect(
      run(outside.tools, "searchGoogleFiles", { query: "plan" }),
    ).rejects.toBeInstanceOf(PluginToolInputError);
    expect(outside.fetch).not.toHaveBeenCalled();

    const { fetch, tools } = docsTools(
      Response.json({ error: { message: "Invalid Value" } }, { status: 400 }),
      Response.json({ files: [] }),
    );
    await expect(
      run(tools, "searchGoogleFiles", { query: "plan" }),
    ).rejects.toThrow("Google rejected the search.");
    // A rejected query is not retried without the requester's terms.
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("shows only company-owned files in search", async () => {
    const inSharedDrive = { driveId: "drive", owners: undefined };
    const { tools } = docsTools(
      Response.json({
        files: [{ ...SEARCH_DOC, ...inSharedDrive, id: "named-drive-file" }],
      }),
      Response.json({
        files: [
          { ...SEARCH_DOC, ...inSharedDrive, id: "findable-drive-file" },
          {
            ...SEARCH_DOC,
            id: "external-file",
            owners: [{ emailAddress: "eve@other.com" }],
          },
          { ...SEARCH_DOC, id: "no-owner-file", owners: undefined },
          SEARCH_DOC,
        ],
      }),
    );
    // A shared-drive file shows only when it names the requester. A file
    // owned outside the allowed domains, or without owner data, never shows.
    const search = await run(tools, "searchGoogleFiles", { query: "plan" });
    expect(
      (search as { files: { file_id: string }[] }).files.map(
        (file) => file.file_id,
      ),
    ).toEqual(["named-drive-file", DOC_ID]);
  });

  it("explains a file Junior cannot open, a file of the wrong type, and a grant without Drive access", async () => {
    const { fetch, tools } = docsTools(
      Response.json({ error: { message: "File not found" } }, { status: 404 }),
      Response.json({
        id: DOC_ID,
        mimeType: "application/vnd.google-apps.spreadsheet",
        name: "Budget",
      }),
      Response.json({
        id: DOC_ID,
        mimeType: "application/vnd.google-apps.drawing",
        name: "Org chart",
      }),
      Response.json({
        id: DOC_ID,
        mimeType: "application/vnd.google-apps.document",
        name: "Q4 plan",
      }),
      Response.json(
        {
          error: {
            details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }],
            message: "Request had insufficient authentication scopes.",
          },
        },
        { status: 403 },
      ),
    );

    const hidden = run(tools, "readGoogleFile", { file: DOC_ID });
    await expect(hidden).rejects.toThrow(PluginToolInputError);
    await expect(hidden).rejects.toThrow(
      `Your Google account (${ACCOUNT_EMAIL}) cannot open this file`,
    );
    // A Docs link must open a Doc, even when Drive has another type.
    await expect(
      run(tools, "readGoogleFile", {
        file: `https://docs.google.com/document/d/${DOC_ID}/edit`,
      }),
    ).rejects.toThrow('"Budget" is not a Google Doc (');
    await expect(
      run(tools, "readGoogleFile", { file: DOC_ID }),
    ).rejects.toThrow(
      '"Org chart" is not a Google Doc or Google Slides presentation or Google Sheet (application/vnd.google-apps.drawing).',
    );
    // A range is only for a Sheet, so the Doc is not read.
    await expect(
      run(tools, "readGoogleFile", { file: DOC_ID, range: "A1:B2" }),
    ).rejects.toThrow('"Q4 plan" is not a Google Sheet, so it has no range.');
    expect(fetch).toHaveBeenCalledTimes(4);
    await expect(
      run(tools, "readGoogleFile", { file: DOC_ID }),
    ).rejects.toThrow("An admin must reconnect it");
  });

  it("saves any other Drive file in the sandbox, in parts", async () => {
    const pptx = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);
    const { fetch, sandbox, tools } = docsTools(
      Response.json({
        id: SLIDES_ID,
        mimeType:
          "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        name: "Offsite deck.pptx",
        size: "4",
        webViewLink: `https://docs.google.com/presentation/d/${SLIDES_ID}/edit`,
      }),
      new Response(pptx, {
        headers: { "content-type": "application/octet-stream" },
      }),
    );

    // Slides opens an Office file with a normal Slides link.
    const result = await run(tools, "readGoogleFile", {
      file: `https://docs.google.com/presentation/d/${SLIDES_ID}/edit?rtpof=true&resourcekey=0-key`,
    });

    const directory = `/sandbox/google-files/${SLIDES_ID}`;
    const path = `${directory}/Offsite_deck.pptx`;
    expect(result).toMatchObject({
      path,
      title: "Offsite deck.pptx",
      type: "file",
    });
    const download = fetch.mock.calls[1][0];
    expect(download.operation).toBe("google.drive.file.download");
    expect(new URL(download.request.url).searchParams.get("alt")).toBe("media");
    expect(download.request.headers.get("X-Goog-Drive-Resource-Keys")).toBe(
      `${SLIDES_ID}/0-key`,
    );
    const part = `${directory}/.part`;
    const [written] = sandbox.writeFile.mock.calls.map(([input]) => input);
    expect(written.path).toBe(part);
    expect(Buffer.from(written.content)).toEqual(Buffer.from(pptx));
    // Each part is appended to the file, so no join holds a second copy.
    expect(sandbox.run).toHaveBeenLastCalledWith({
      args: ["-c", expect.any(String), "sh", part, path],
      cmd: "sh",
    });

    // A download larger than one part is written as several parts.
    sandbox.writeFile.mockClear();
    fetch
      .mockResolvedValueOnce(
        Response.json({
          id: SLIDES_ID,
          mimeType: "video/mp4",
          name: "Demo.mp4",
        }),
      )
      .mockResolvedValueOnce(new Response(new Uint8Array(9 * 1024 * 1024)));
    await run(tools, "readGoogleFile", { file: SLIDES_ID });
    expect(
      sandbox.writeFile.mock.calls.map(([input]) => input.content.byteLength),
    ).toEqual([8 * 1024 * 1024, 1024 * 1024]);

    // A file too large for the sandbox is refused before the download.
    fetch.mockResolvedValueOnce(
      Response.json({
        id: SLIDES_ID,
        mimeType: "video/mp4",
        name: "Meet recording",
        size: "3000000000",
      }),
    );
    await expect(
      run(tools, "readGoogleFile", { file: SLIDES_ID }),
    ).rejects.toThrow('"Meet recording" is larger than 2 GB');
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it("reads every tab of a Sheet as CSV, and the text and notes of each slide", async () => {
    const { fetch, tools } = docsTools(
      Response.json({
        id: SHEET_ID,
        mimeType: "application/vnd.google-apps.spreadsheet",
        name: "Budget",
      }),
      Response.json({
        sheets: [
          { properties: { sheetType: "GRID", title: "Q4" } },
          { properties: { sheetType: "OBJECT", title: "Chart" } },
          { properties: { sheetType: "GRID", title: "Bob's tab" } },
        ],
      }),
      Response.json({
        valueRanges: [
          {
            range: "Q4!A1:B2",
            values: [
              ["Item", "Cost"],
              ["Laptops, new", "$1,200"],
            ],
          },
          { range: "'Bob''s tab'!A1:A1", values: [['Say "hi"']] },
        ],
      }),
      Response.json({
        id: SLIDES_ID,
        mimeType: "application/vnd.google-apps.presentation",
        name: "Kickoff",
      }),
      Response.json({
        slides: [
          {
            pageElements: [
              textBox("Kickoff\n"),
              {
                elementGroup: {
                  children: [
                    {
                      table: {
                        tableRows: [
                          {
                            tableCells: [
                              { text: slidesText("Q4") },
                              { text: slidesText("Ship\n") },
                            ],
                          },
                        ],
                      },
                    },
                  ],
                },
              },
              { image: { contentUrl: "https://example.com/logo.png" } },
            ],
            slideProperties: {
              notesPage: {
                notesProperties: { speakerNotesObjectId: "notes" },
                pageElements: [
                  textBox("Not notes", "thumbnail"),
                  textBox("Say hello.\n", "notes"),
                ],
              },
            },
          },
          { pageElements: [] },
        ],
      }),
    );

    const sheet = await run(tools, "readGoogleFile", {
      file: `https://docs.google.com/spreadsheets/d/${SHEET_ID}/edit#gid=0`,
    });
    const batchGet = new URL(fetch.mock.calls[2][0].request.url);
    expect(batchGet.host).toBe("sheets.googleapis.com");
    expect(batchGet.searchParams.getAll("ranges")).toEqual([
      "'Q4'",
      "'Bob''s tab'",
    ]);
    expect(sheet).toMatchObject({
      ranges: [
        {
          content: 'Item,Cost\n"Laptops, new","$1,200"',
          range: "Q4!A1:B2",
          truncated: false,
        },
        {
          content: '"Say ""hi"""',
          range: "'Bob''s tab'!A1:A1",
          truncated: false,
        },
      ],
      file_id: SHEET_ID,
      tabs: ["Q4", "Bob's tab"],
      title: "Budget",
      truncated: false,
      type: "spreadsheet",
    });

    const slides = await run(tools, "readGoogleFile", {
      file: `https://docs.google.com/presentation/d/${SLIDES_ID}/edit`,
    });
    expect(new URL(fetch.mock.calls[4][0].request.url).host).toBe(
      "slides.googleapis.com",
    );
    expect(slides).toMatchObject({
      file_id: SLIDES_ID,
      slide_count: 2,
      slides: [
        { notes: "Say hello.", slide_number: 1, text: "Kickoff\nQ4 | Ship" },
        { slide_number: 2, text: "" },
      ],
      title: "Kickoff",
      truncated: false,
      type: "presentation",
    });
  });

  it("reads a Sheet with one range and Slides from a bare file id", async () => {
    const { fetch, tools } = docsTools(
      Response.json({
        id: SHEET_ID,
        mimeType: "application/vnd.google-apps.spreadsheet",
        name: "Budget",
      }),
      Response.json({ sheets: [{ properties: { title: "Q4" } }] }),
      Response.json({
        valueRanges: [{ range: "Q4!A1:A1", values: [["Item"]] }],
      }),
      Response.json({
        id: SLIDES_ID,
        mimeType: "application/vnd.google-apps.presentation",
        name: "Kickoff",
      }),
      Response.json({ slides: [{ pageElements: [textBox("Hi")] }] }),
    );

    const sheet = await run(tools, "readGoogleFile", {
      file: SHEET_ID,
      range: "Q4!A1:A1",
    });
    expect(
      new URL(fetch.mock.calls[2][0].request.url).searchParams.getAll("ranges"),
    ).toEqual(["Q4!A1:A1"]);
    expect(sheet).toMatchObject({
      file_id: SHEET_ID,
      ranges: [{ content: "Item", range: "Q4!A1:A1" }],
      type: "spreadsheet",
    });
    expect(sheet).not.toHaveProperty("content");

    const slides = await run(tools, "readGoogleFile", { file: SLIDES_ID });
    expect(slides).toMatchObject({
      file_id: SLIDES_ID,
      slides: [{ slide_number: 1, text: "Hi" }],
      type: "presentation",
    });
    expect(slides).not.toHaveProperty("ranges");
  });
});
