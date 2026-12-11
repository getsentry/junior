/**
 * Google plugin runtime boundary.
 *
 * Junior acts as its own Google Workspace account. A Junior admin connects
 * that account out of band, through the dashboard Admin page or the CLI.
 * Calendar, Docs, Sheets, and Slides tools and link cards use host-owned
 * egress, and the sandbox gets no Google credential.
 */
import {
  defineJuniorPlugin,
  type PluginRegistration,
  type PluginToolDefinition,
  withToolContext,
} from "@sentry/junior-plugin-api";
import { createGoogleCliCommand } from "./cli";
import {
  GOOGLE_ACCOUNT_EMAIL_ENV,
  GOOGLE_ALLOWED_DOMAINS_ENV,
  GOOGLE_CLIENT_ID_ENV,
  GOOGLE_CLIENT_SECRET_ENV,
  readGoogleConfig,
} from "./config";
import {
  GOOGLE_API_DOMAINS,
  googleGrantForEgress,
  issueGoogleCredential,
} from "./credentials";
import { googleCalendarLinks } from "./links/calendar";
import { googleFileLinks } from "./links/files";
import { googleImages } from "./links/thumbnails";
import { createGooglePickRoutes, isGooglePickCallback } from "./pick-routes";
import { createGoogleSetupPage, createGoogleSetupRoutes } from "./setup-routes";
import type { GoogleDb } from "./store";
import type { GoogleToolContext } from "./google-api";
import { cancelCalendarEventTool } from "./tools/cancel-event";
import { createGoogleDocTool } from "./tools/create-doc";
import { createCalendarEventTool } from "./tools/create-event";
import { createGoogleSlidesTool } from "./tools/create-slides";
import { findMeetingTimesTool } from "./tools/find-meeting-times";
import { getGoogleDrivePickLinkTool } from "./tools/get-drive-pick-link";
import { insertGoogleDocContentTool } from "./tools/insert-doc-content";
import { listGoogleFileCommentsTool } from "./tools/list-file-comments";
import { listCalendarEventsTool } from "./tools/list-events";
import { readGoogleFileTool } from "./tools/read-file";
import { readMeetingTranscriptTool } from "./tools/read-meeting-transcript";
import { readGoogleSlidesLayoutTool } from "./tools/read-slides-layout";
import { replaceGoogleDocContentTool } from "./tools/replace-doc-content";
import { replaceGoogleDocTextTool } from "./tools/replace-doc-text";
import { searchGoogleFilesTool } from "./tools/search-files";
import { getGoogleSlideThumbnailTool } from "./tools/slide-thumbnail";
import { updateCalendarEventTool } from "./tools/update-event";
import { updateGoogleSlidesTool } from "./tools/update-slides";
import { googleInboxSubjectKinds } from "./inbox-subjects";

/** Register Junior's Google Workspace plugin. */
export function googlePlugin(): PluginRegistration {
  return defineJuniorPlugin({
    packageName: "@sentry/junior-google",
    manifest: {
      name: "google",
      displayName: "Google Workspace",
      description:
        "Google Calendar scheduling, Meet transcripts, Google Docs and Slides editing, and Google Docs, Sheets, and Slides reading as your own Google Workspace account, plus Drive files that people pick themselves",
      domains: GOOGLE_API_DOMAINS,
      envVars: {
        [GOOGLE_CLIENT_ID_ENV]: {},
        [GOOGLE_CLIENT_SECRET_ENV]: {},
        [GOOGLE_ACCOUNT_EMAIL_ENV]: {},
        [GOOGLE_ALLOWED_DOMAINS_ENV]: {},
      },
    },
    cli: {
      commands: [createGoogleCliCommand()],
    },
    userPages: [createGoogleSetupPage()],
    inboxSubjects: googleInboxSubjectKinds,
    objectLinks: [googleFileLinks, googleCalendarLinks],
    images: googleImages,
    hooks: {
      apiRoutes(ctx) {
        const config = readGoogleConfig();
        if (!config) {
          return undefined;
        }
        const setup = createGoogleSetupRoutes({
          config,
          db: ctx.db as GoogleDb,
        });
        const pick = createGooglePickRoutes({
          config,
          messages: ctx.messages,
        });
        return {
          fetch: (request, context) =>
            new URL(request.url).pathname.startsWith("/pick/") ||
            isGooglePickCallback(request)
              ? pick.fetch(request, context)
              : setup.fetch(request, context),
        };
      },
      grantForEgress: googleGrantForEgress,
      issueCredential: issueGoogleCredential,
      tools(): Record<string, PluginToolDefinition> {
        const config = readGoogleConfig();
        if (!config) {
          return {};
        }
        return withToolContext(
          {
            cancelCalendarEvent: cancelCalendarEventTool,
            createCalendarEvent: createCalendarEventTool,
            createGoogleDoc: createGoogleDocTool,
            createGoogleSlides: createGoogleSlidesTool,
            findMeetingTimes: findMeetingTimesTool,
            getGoogleDrivePickLink: getGoogleDrivePickLinkTool,
            getGoogleSlideThumbnail: getGoogleSlideThumbnailTool,
            insertGoogleDocContent: insertGoogleDocContentTool,
            listCalendarEvents: listCalendarEventsTool,
            listGoogleFileComments: listGoogleFileCommentsTool,
            readGoogleFile: readGoogleFileTool,
            readGoogleSlidesLayout: readGoogleSlidesLayoutTool,
            readMeetingTranscript: readMeetingTranscriptTool,
            replaceGoogleDocContent: replaceGoogleDocContentTool,
            replaceGoogleDocText: replaceGoogleDocTextTool,
            searchGoogleFiles: searchGoogleFilesTool,
            updateCalendarEvent: updateCalendarEventTool,
            updateGoogleSlides: updateGoogleSlidesTool,
          },
          (ctx): GoogleToolContext => ({
            accountEmail: config.accountEmail,
            allowedDomains: config.allowedDomains,
            ...(ctx.conversationId
              ? { conversationId: ctx.conversationId }
              : undefined),
            ...(ctx.conversationLink
              ? { conversationLink: ctx.conversationLink }
              : undefined),
            ...(ctx.publicImages
              ? { publicImages: ctx.publicImages }
              : undefined),
            egress: ctx.egress,
            sandbox: ctx.sandbox,
            users: ctx.users,
          }),
        );
      },
    },
  });
}
