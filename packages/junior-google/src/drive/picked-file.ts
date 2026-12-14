/**
 * Copy one Drive file that a person picked in the Google Picker. The pick
 * grants the file to their short-lived `drive.file` token, not to Junior's
 * account, so the file is downloaded once with that token, which is not kept.
 */
import type { PluginMessageFile } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { GoogleConfig } from "../config";
import {
  AUTHORIZE_ENDPOINT,
  pkceChallenge,
  postTokenEndpoint,
  tokenResponseSchema,
  type GoogleSignInRequest,
} from "../oauth";

/** The only scope that a pick asks for. */
export const DRIVE_FILE_SCOPE = "https://www.googleapis.com/auth/drive.file";
const DRIVE_FILES_ENDPOINT = "https://www.googleapis.com/drive/v3/files";
const CONTENT_TYPE = /^[a-z0-9][\w.+-]*\/[a-z0-9][\w.+-]*$/;

/**
 * Formats for Google-native files, which have no bytes of their own. Each is
 * a format that Junior reads in the Sandbox.
 */
const EXPORTS: Record<string, { contentType: string; extension: string }> = {
  "application/vnd.google-apps.document": {
    contentType: "text/markdown",
    extension: "md",
  },
  "application/vnd.google-apps.presentation": {
    contentType: "application/pdf",
    extension: "pdf",
  },
  // Google exports only the first sheet as CSV.
  "application/vnd.google-apps.spreadsheet": {
    contentType: "text/csv",
    extension: "csv",
  },
};

const fileMetadataSchema = z.object({
  capabilities: z.object({ canDownload: z.boolean().optional() }).optional(),
  mimeType: z.string(),
  name: z.string(),
  size: z.string().optional(),
});

const driveErrorSchema = z.object({
  error: z.object({
    errors: z.array(z.object({ reason: z.string() })).optional(),
  }),
});

/** Read the reason of a Drive API error, such as `exportSizeLimitExceeded`. */
async function driveErrorReason(response: Response): Promise<string> {
  const parsed = driveErrorSchema.safeParse(
    await response.json().catch(() => undefined),
  );
  return parsed.success ? (parsed.data.error.errors?.[0]?.reason ?? "") : "";
}

/** A pick that cannot become an attachment. The message is safe to show. */
export class GooglePickError extends Error {
  override name = "GooglePickError";
}

/**
 * Build the consent URL that opens the Google Picker in the browser tab.
 *
 * `trigger_onepick` shows the Picker inside consent, and Google allows only
 * `drive.file` with it. Without `access_type=offline`, Google returns no
 * refresh token.
 */
export function googlePickAuthorizationUrl(input: {
  config: GoogleConfig;
  loginHint: string;
  redirectUri: string;
  request: GoogleSignInRequest;
}): string {
  const url = new URL(AUTHORIZE_ENDPOINT);
  url.search = new URLSearchParams({
    client_id: input.config.clientId,
    code_challenge: pkceChallenge(input.request.codeVerifier),
    code_challenge_method: "S256",
    login_hint: input.loginHint,
    prompt: "consent",
    redirect_uri: input.redirectUri,
    response_type: "code",
    scope: DRIVE_FILE_SCOPE,
    state: input.request.state,
    trigger_onepick: "true",
  }).toString();
  return url.toString();
}

/** Exchange the Picker's authorization code for a `drive.file` access token. */
export async function exchangeGooglePickCode(input: {
  code: string;
  codeVerifier: string;
  config: GoogleConfig;
  redirectUri: string;
}): Promise<string> {
  const result = await postTokenEndpoint({
    client_id: input.config.clientId,
    client_secret: input.config.clientSecret,
    code: input.code,
    code_verifier: input.codeVerifier,
    grant_type: "authorization_code",
    redirect_uri: input.redirectUri,
  });
  if (!result.ok) {
    throw new GooglePickError(
      `Google rejected the sign-in (${result.error}). Start again.`,
    );
  }
  return tokenResponseSchema.parse(result.value).access_token;
}

function driveRequest(accessToken: string, url: URL): Promise<Response> {
  return fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
}

/**
 * Open one picked file as an attachment body. A Google-native file is
 * exported to a format from `EXPORTS`. Other files stream as stored.
 */
export async function openPickedFile(input: {
  accessToken: string;
  fileId: string;
}): Promise<PluginMessageFile> {
  const fileUrl = new URL(
    `${DRIVE_FILES_ENDPOINT}/${encodeURIComponent(input.fileId)}`,
  );
  fileUrl.searchParams.set(
    "fields",
    "capabilities/canDownload,mimeType,name,size",
  );
  fileUrl.searchParams.set("supportsAllDrives", "true");
  const metadata = await driveRequest(input.accessToken, fileUrl);
  if (!metadata.ok) {
    throw new GooglePickError(
      `Google Drive did not return the file (HTTP ${metadata.status}). Pick it again.`,
    );
  }
  const file = fileMetadataSchema.parse(await metadata.json());
  if (file.capabilities?.canDownload === false) {
    throw new GooglePickError(
      "The owner of this file turned off downloads, so it cannot be copied.",
    );
  }
  if (file.mimeType === "application/vnd.google-apps.shortcut") {
    throw new GooglePickError(
      "This is a shortcut. Pick the file that it points to.",
    );
  }

  if (file.mimeType.startsWith("application/vnd.google-apps.")) {
    const format = EXPORTS[file.mimeType];
    if (!format) {
      throw new GooglePickError(
        "This type of Google file cannot be attached. Pick a Doc, Sheet, Slides file, or an uploaded file.",
      );
    }
    const exportUrl = new URL(`${fileUrl.origin}${fileUrl.pathname}/export`);
    exportUrl.searchParams.set("mimeType", format.contentType);
    const exported = await driveRequest(input.accessToken, exportUrl);
    if (!exported.ok) {
      if ((await driveErrorReason(exported)) === "exportSizeLimitExceeded") {
        throw new GooglePickError(
          "Google exports files of up to 10 MB, and this one is larger. Download it from Drive and attach it instead.",
        );
      }
      throw new GooglePickError(
        `Google Drive could not export the file (HTTP ${exported.status}).`,
      );
    }
    // Google caps exports at 10 MB, so the body fits in memory.
    const data = new Uint8Array(await exported.arrayBuffer());
    return {
      body: new Blob([data]).stream(),
      bytes: data.byteLength,
      contentType: format.contentType,
      filename: `${file.name}.${format.extension}`,
    };
  }

  const bytes = Number(file.size);
  if (!Number.isSafeInteger(bytes) || bytes <= 0) {
    throw new GooglePickError("Google Drive did not report the file size.");
  }
  const mediaUrl = new URL(fileUrl);
  mediaUrl.search = "";
  mediaUrl.searchParams.set("alt", "media");
  mediaUrl.searchParams.set("supportsAllDrives", "true");
  const media = await driveRequest(input.accessToken, mediaUrl);
  if (!media.ok || !media.body) {
    throw new GooglePickError(
      `Google Drive could not download the file (HTTP ${media.status}).`,
    );
  }
  const contentType = file.mimeType.toLowerCase();
  return {
    body: media.body,
    bytes,
    contentType: CONTENT_TYPE.test(contentType)
      ? contentType
      : "application/octet-stream",
    filename: file.name,
  };
}
