import type { AppContext } from "@/app/context";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import {
  defineJuniorPlugin,
  pluginUserPageContentSchema,
  pluginUserPageLinksSchema,
} from "@sentry/junior-plugin-api";
import { createJuniorApi } from "@/api";
import { resolveViewerUser, setUserAdminFromSql } from "@/chat/plugins/viewer";
import type { JuniorApiEnv } from "@/api/route";
import { migrateSchema } from "@/chat/conversations/sql/migrations";
import { createSqlStore } from "@/chat/conversations/sql/store";
import { createConfiguredJuniorSqlFixture } from "../../fixtures/sql";
import {
  installTestAppContext,
  useAppContext,
} from "../../fixtures/app-context";

const testApp = useAppContext();

function plugin() {
  return defineJuniorPlugin({
    manifest: {
      name: "notes",
      displayName: "Notes",
      description: "Team notes.",
    },
    userPages: [
      {
        id: "memories",
        label: "Memories",
        description: "Personal facts Junior remembers about you.",
        read(ctx) {
          return {
            type: "list" as const,
            emptyText: "No personal memories yet.",
            records: ctx.viewer.identities.map((identity) => ({
              id: `${identity.provider}:${identity.providerSubjectId}`,
              title: ctx.viewer.email,
            })),
          };
        },
      },
      {
        id: "storage",
        label: "Memory storage",
        description: "Admin-only storage setup.",
        navigation: "admin",
        read() {
          return {
            type: "list" as const,
            records: [
              {
                id: "storage",
                title: "Memory storage",
                actions: [
                  {
                    href: "/api/plugins/notes/storage/connect",
                    label: "Connect",
                    method: "GET" as const,
                  },
                ],
              },
            ],
          };
        },
      },
    ],
  });
}

/** Pages of the test plugin, without the pages of core Memory. */
function notesPages<Page extends { pluginName: string }>(pages: Page[]) {
  return pages.filter((page) => page.pluginName === "notes");
}

function authenticatedApi(appContext: AppContext, email: string) {
  const app = new Hono<JuniorApiEnv>();
  app.use("*", async (context, next) => {
    const viewer = await resolveViewerUser(appContext, email);
    if (!viewer) {
      throw new Error(`missing viewer for ${email}`);
    }
    context.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: appContext }));
  return app;
}

describe("plugin user page API", () => {
  test("discovers registered pages without exposing their reader", async () => {
    const appContext = installTestAppContext({ plugins: [plugin()] });

    const response = await createJuniorApi({ app: appContext }).request(
      "http://localhost/api/user-pages",
    );

    expect(response.status).toBe(200);
    expect(
      notesPages(pluginUserPageLinksSchema.parse(await response.json())),
    ).toEqual([
      {
        description: "Personal facts Junior remembers about you.",
        id: "memories",
        label: "Memories",
        navigation: "profile",
        pluginDisplayName: "Notes",
        pluginName: "notes",
      },
    ]);
  });

  test("requires an authenticated viewer to read a page", async () => {
    const appContext = installTestAppContext({ plugins: [plugin()] });

    const response = await createJuniorApi({ app: appContext }).request(
      "http://localhost/api/user-pages/notes/memories",
    );

    expect(response.status).toBe(401);
  });

  test("passes validated search and pagination state to the page reader", async () => {
    let receivedInput: unknown;
    const appContext = installTestAppContext({
      plugins: [
        defineJuniorPlugin({
          manifest: {
            name: "notes",
            displayName: "Notes",
            description: "Team notes.",
          },
          userPages: [
            {
              id: "memories",
              label: "Memories",
              description: "Personal facts Junior remembers about you.",
              read(_ctx, input) {
                receivedInput = input;
                return {
                  type: "list",
                  records: [],
                };
              },
            },
          ],
        }),
      ],
    });

    const response = await authenticatedApi(
      appContext,
      "viewer@example.com",
    ).request(
      "http://localhost/api/user-pages/notes/memories?q=runbooks&filter=preferences&cursor=next-page&limit=12",
    );

    expect(response.status).toBe(200);
    expect(receivedInput).toEqual({
      cursor: "next-page",
      filter: "preferences",
      limit: 12,
      query: "runbooks",
    });

    const emptyLimit = await authenticatedApi(
      appContext,
      "viewer@example.com",
    ).request("http://localhost/api/user-pages/notes/memories?limit=");
    expect(emptyLimit.status).toBe(200);
    expect(receivedInput).toEqual({ limit: 20 });

    const invalid = await authenticatedApi(
      appContext,
      "viewer@example.com",
    ).request("http://localhost/api/user-pages/notes/memories?limit=500");
    expect(invalid.status).toBe(400);
  });

  test("passes only identities linked to the authenticated viewer", async () => {
    const fixture = createConfiguredJuniorSqlFixture(testApp());
    const store = createSqlStore(fixture.sql, testApp().state);
    try {
      await migrateSchema(fixture.sql);
      await store.recordActivity({
        conversationId: "slack:C123:user-page",
        actor: {
          email: "viewer@example.com",
          platform: "slack",
          slackUserId: "U123",
          teamId: "T123",
        },
        destination: {
          channelId: "C123",
          platform: "slack",
          teamId: "T123",
        },
        title: "Viewer conversation",
        visibility: "public",
      });
      await store.recordActivity({
        conversationId: "slack:C123:other-user-page",
        actor: {
          email: "other@example.com",
          platform: "slack",
          slackUserId: "U999",
          teamId: "T123",
        },
        destination: {
          channelId: "C123",
          platform: "slack",
          teamId: "T123",
        },
        title: "Other viewer conversation",
        visibility: "public",
      });
      const appContext = installTestAppContext({ plugins: [plugin()] });

      const response = await authenticatedApi(
        appContext,
        "VIEWER@example.com",
      ).request("http://localhost/api/user-pages/notes/memories");

      expect(response.status).toBe(200);
      expect(pluginUserPageContentSchema.parse(await response.json())).toEqual({
        type: "list",
        emptyText: "No personal memories yet.",
        records: [
          {
            id: "slack:U123",
            title: "viewer@example.com",
          },
        ],
      });

      // Admin pages stay hidden and unreadable until the viewer is an admin.
      const adminPageUrl = "http://localhost/api/user-pages/notes/storage";
      const hidden = await authenticatedApi(
        appContext,
        "viewer@example.com",
      ).request("http://localhost/api/user-pages");
      expect(
        notesPages(pluginUserPageLinksSchema.parse(await hidden.json())).map(
          (page) => page.id,
        ),
      ).toEqual(["memories"]);
      expect(
        (
          await authenticatedApi(appContext, "viewer@example.com").request(
            adminPageUrl,
          )
        ).status,
      ).toBe(404);

      await setUserAdminFromSql(
        appContext,
        appContext.sql.db(),
        "viewer@example.com",
        true,
      );
      const listed = await authenticatedApi(
        appContext,
        "viewer@example.com",
      ).request("http://localhost/api/user-pages");
      expect(
        notesPages(pluginUserPageLinksSchema.parse(await listed.json())).map(
          (page) => [page.id, page.navigation],
        ),
      ).toEqual([
        ["memories", "profile"],
        ["storage", "admin"],
      ]);
      const served = await authenticatedApi(
        appContext,
        "viewer@example.com",
      ).request(adminPageUrl);
      expect(served.status).toBe(200);
      expect(
        pluginUserPageContentSchema.parse(await served.json()).records[0]
          ?.actions,
      ).toEqual([
        {
          href: "/api/plugins/notes/storage/connect",
          label: "Connect",
          method: "GET",
        },
      ]);

      // Revoking takes effect on the next request.
      await setUserAdminFromSql(
        appContext,
        appContext.sql.db(),
        "viewer@example.com",
        false,
      );
      expect(
        (
          await authenticatedApi(appContext, "viewer@example.com").request(
            adminPageUrl,
          )
        ).status,
      ).toBe(404);
    } finally {
      await fixture.close();
    }
  });
});
