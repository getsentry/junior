import {
  definePluginTool,
  pluginToolOutputSchema,
  PluginToolInputError,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import {
  fileOutputFields,
  fileReferenceSchema,
  GOOGLE_FILE_TYPES,
  googleFileMimeType,
  googleLinkFileType,
  MAX_CONTENT_CHARS,
  parseFileReference,
  requireFileType,
} from "../drive/files";
import { docOutputFields, readDocContent } from "../docs/read";
import { readSheetContent, sheetOutputFields } from "../sheets/read";
import { readSlidesContent, slidesOutputFields } from "../slides/read";
import { readRequesterFileMetadata } from "../drive/file-access";
import { officeFileExtension, saveOfficeFile } from "../drive/office-file";
import type { GoogleToolContext } from "../google-api";

const inputSchema = z
  .object({
    file: fileReferenceSchema("Google Docs, Sheets, or Slides"),
    range: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .optional()
      .describe(
        "Sheets only: the A1 range to read, such as 'Budget' for one tab or 'Budget!A1:F50'. Omit to read every tab.",
      ),
  })
  .strict();

const outputSchema = pluginToolOutputSchema.extend({
  target: z.literal("readGoogleFile"),
  file_id: z.string(),
  modified_at: z.string().optional(),
  title: z.string(),
  truncated: z
    .boolean()
    .describe(
      `True when the content is longer than ${MAX_CONTENT_CHARS} characters and the end is left out. For a Sheet, pass a smaller range to read the rest.`,
    ),
  type: z.enum([...GOOGLE_FILE_TYPES, "office_file"]),
  url: z.string().optional(),
  mime_type: z.string().optional().describe("Only for an Office file."),
  path: z
    .string()
    .optional()
    .describe(
      "Only for an Office file: where it is saved in the sandbox. The result has no content; read the file there.",
    ),
  ...docOutputFields,
  ...sheetOutputFields,
  ...slidesOutputFields,
});

/**
 * Read one Google Doc, Sheet, or Slides file, whichever the link or file id
 * names.
 *
 * A Docs, Sheets, or Slides link names its type in the path, and the file
 * must have that type. A bare file id, or a Drive link, takes the type from
 * the file's Drive MIME type.
 */
export const readGoogleFileTool = definePluginTool({
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
    readOnlyHint: true,
  },
  description:
    "Read one Google Doc, Sheet, or Slides file by link or file id, as your own Google account sees it. A Doc returns Markdown and a revision_id for the Doc edit tools, a Sheet cells as CSV, and Slides slide text and speaker notes. A Word, PowerPoint, or Excel file in Drive is saved in the sandbox instead. Only for files that the requester can open too. No comments; use listGoogleFileComments. Contents can be private: share only what the requester needs, and avoid repeating them in public channels.",
  inputSchema,
  outputSchema,
  async execute(input, _options, ctx: GoogleToolContext) {
    const ref = parseFileReference(input.file);
    const linkType = URL.canParse(input.file)
      ? googleLinkFileType(new URL(input.file))
      : undefined;
    const metadata = await readRequesterFileMetadata(ctx, ref);
    const extension = officeFileExtension(metadata.mimeType);
    if (
      input.range &&
      metadata.mimeType !== googleFileMimeType("spreadsheet")
    ) {
      throw new PluginToolInputError(
        `"${metadata.name}" is not a Google Sheet, so it has no range. Read it without one.`,
      );
    }
    if (extension) {
      return {
        target: "readGoogleFile" as const,
        ...fileOutputFields(metadata),
        file_id: metadata.id,
        mime_type: metadata.mimeType,
        path: await saveOfficeFile(ctx, ref, { ...metadata, extension }),
        title: metadata.name,
        truncated: false,
        type: "office_file" as const,
      };
    }
    const file = requireFileType(
      metadata,
      linkType ? [linkType] : GOOGLE_FILE_TYPES,
    );
    const content =
      file.type === "document"
        ? await readDocContent(ctx, ref)
        : file.type === "spreadsheet"
          ? await readSheetContent(ctx, ref, input.range)
          : await readSlidesContent(ctx, ref);
    return {
      target: "readGoogleFile" as const,
      ...fileOutputFields(file),
      ...content,
      file_id: file.id,
      title: file.name,
      type: file.type,
    };
  },
});
