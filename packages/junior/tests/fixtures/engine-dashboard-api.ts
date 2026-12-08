import { Hono } from "hono";
import {
  createJuniorApi,
  type JuniorApiOptions,
  type JuniorApiVariables,
} from "@/api";
import { resolveViewerUser } from "@/chat/plugins/viewer";

const FIXTURE_VIEWER_HEADER = "x-fixture-viewer";

/**
 * The engine fixture's requests to the dashboard's API, as a viewer. The
 * dashboard package mounts this API and signs people in, and junior's tests
 * can't import it. Its sign-in is the one part the fixture skips: each request
 * names its viewer's email in a header that only this mount reads.
 */
export function createDashboardRequest(options: JuniorApiOptions) {
  const mount = () => {
    const api = new Hono<{ Variables: JuniorApiVariables }>();
    api.use("*", async (context, next) => {
      const email = context.req.header(FIXTURE_VIEWER_HEADER) ?? "";
      const viewer = await resolveViewerUser(options.app, email);
      if (!viewer) throw new Error(`Expected a viewer for ${email}`);
      context.set("viewer", viewer);
      await next();
    });
    api.route("/", createJuniorApi(options));
    return api;
  };
  // The mount builds the OpenAPI document, so only a test that calls the API
  // builds it.
  let api: ReturnType<typeof mount> | undefined;
  return async (viewerEmail: string, url: string | URL, init?: RequestInit) => {
    api ??= mount();
    const headers = new Headers(init?.headers);
    headers.set(FIXTURE_VIEWER_HEADER, viewerEmail);
    const response = await api.request(
      new URL(url, "http://fixture.localhost"),
      { ...init, headers },
    );
    if (!response.ok) {
      throw new Error(
        `${url} returned ${response.status}: ${await response.text()}`,
      );
    }
    return response;
  };
}
