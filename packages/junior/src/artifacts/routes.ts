/**
 * The app routes of artifacts: the artifact hosts, which are whole hostnames,
 * and the internal routes of the jobs that people start from the dashboard.
 */
import type { Hono, MiddlewareHandler } from "hono";
import type { AppContext } from "@/app/context-types";
import {
  JUNIOR_ARTIFACT_PREVIEW_REOPEN_CALLBACK_ROUTE,
  JUNIOR_ARTIFACT_PUBLISH_CALLBACK_ROUTE,
} from "@/deployment";
import { serveArtifactPreview } from "./preview";
import { createVercelArtifactPreviewReopenCallback } from "./preview-reopen";
import { createVercelArtifactPublishJobCallback } from "./publish-job";
import { readHostManifest, serveArtifact } from "./serve";
import { parseArtifactHost } from "./session";
import { handleArtifactSignIn } from "./sign-in";

/**
 * Answer a request for an artifact host: its sign-in, its dev preview, or
 * its published version. Other hosts go on to the next route.
 */
export function artifactHostRoute(
  context: AppContext,
  args: { artifactsDomain: string; dashboardOrigin: string },
): MiddlewareHandler {
  const { artifactsDomain, dashboardOrigin } = args;
  return async function artifactHost(c, next) {
    const host = parseArtifactHost(new URL(c.req.url).host, artifactsDomain);
    if (!host) return await next();
    const signIn = await handleArtifactSignIn(context, c.req.raw);
    if (signIn) return signIn;
    return host.dev
      ? await serveArtifactPreview({
          app: context,
          dashboardOrigin,
          request: c.req.raw,
          slug: host.slug,
        })
      : await serveArtifact({
          cdnCache: !host.version,
          dashboardOrigin,
          readManifest: () =>
            readHostManifest(context, { ...host, request: c.req.raw }),
          request: c.req.raw,
          slug: host.slug,
          storage: context.attachmentStorage,
        });
  };
}

/** Mount the queue callback routes of the artifact jobs. */
export function mountArtifactJobRoutes(app: Hono, context: AppContext): void {
  app.post(JUNIOR_ARTIFACT_PUBLISH_CALLBACK_ROUTE, (c) =>
    createVercelArtifactPublishJobCallback(context)(c.req.raw),
  );
  app.post(JUNIOR_ARTIFACT_PREVIEW_REOPEN_CALLBACK_ROUTE, (c) =>
    createVercelArtifactPreviewReopenCallback(context)(c.req.raw),
  );
}
