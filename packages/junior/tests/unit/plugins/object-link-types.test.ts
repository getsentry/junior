import {
  defineJuniorPlugin,
  type ObjectLinkFilter,
} from "@sentry/junior-plugin-api";
import { afterEach, describe, expect, it } from "vitest";
import { findObjectLinkType } from "@/chat/object-cards/link-types";
import { readObjectLinkTypes } from "@/chat/object-cards/resolve";
import { patchConfig } from "../../fixtures/config";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

function plugin(name: string, filters: ObjectLinkFilter[]) {
  return defineJuniorPlugin({
    manifest: { name, displayName: name, description: `${name} links` },
    objectLinks: [
      {
        canView: async () => true,
        filters,
        objectTypes: ["item"],
        resolve: async () => undefined,
      },
    ],
  });
}

function ownerOf(url: string, plugins: ReturnType<typeof plugin>[]) {
  return findObjectLinkType(
    readObjectLinkTypes({ ...testApp(), plugins }),
    new URL(url),
  )?.owner;
}

describe("object link types", () => {
  afterEach(() => {});

  it("picks the most specific filter", () => {
    const plugins = [
      plugin("any-path", [{ host: "docs.example.com" }]),
      plugin("subdomains", [{ host: "*.example.com", path: "/a/b" }]),
      plugin("prefix", [{ host: "docs.example.com", pathPrefix: "/a/" }]),
      plugin("long-prefix", [{ host: "docs.example.com", pathPrefix: "/a/b" }]),
      plugin("pattern", [{ host: "docs.example.com", pathPattern: "/a/*" }]),
      plugin("exact", [{ host: "docs.example.com", path: "/a/b" }]),
      plugin("http", [{ scheme: "http", host: "docs.example.com" }]),
    ];
    expect(
      [
        "https://docs.example.com/a/b/",
        "https://docs.example.com/a/c",
        "https://docs.example.com/a/bc/d",
        "https://docs.example.com/a/c/d",
        "https://docs.example.com/z",
        "https://api.example.com/a/b",
        "http://docs.example.com/a/b",
        "https://example.com/a/b",
      ].map((url) => ownerOf(url, plugins)),
    ).toEqual([
      "exact",
      "pattern",
      "long-prefix",
      "prefix",
      "any-path",
      "subdomains",
      "http",
      "junior",
    ]);
  });

  it("matches dashboard pages, Slack messages, and mailto links to core types", () => {
    const configured = patchConfig(testApp(), {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });
    const types = readObjectLinkTypes({ ...configured, plugins: [] });
    expect(
      [
        "https://junior.example.com/conversations/slack%3AC1%3A1.2",
        "https://junior.example.com/conversations/a/b",
        "https://junior.example.com/people/alice%40example.com",
        "mailto:alice@example.com",
        "https://junior.example.com/automations/daily",
        "https://acme.slack.com/archives/C1/p1712345000100",
        "https://other.example.com/conversations/a",
      ].map((url) => findObjectLinkType(types, new URL(url))?.objectTypes),
    ).toEqual([
      ["conversation"],
      ["web_page"],
      ["person"],
      ["person"],
      ["automation"],
      ["message"],
      ["web_page"],
    ]);
  });

  it("rejects two link types that claim the same URLs", () => {
    expect(() =>
      readObjectLinkTypes({
        ...testApp(),
        plugins: [
          plugin("first", [{ host: "x.com", pathPattern: "/*/status/*" }]),
          plugin("second", [{ host: "x.com", pathPattern: "/jack/*/*" }]),
        ],
      }),
    ).toThrow(/"first\/item" and "second\/item" claim the same URLs/);
    expect(() =>
      readObjectLinkTypes({
        ...testApp(),
        plugins: [
          plugin("first", [{ host: "x.com", pathPattern: "/*/status/*" }]),
          plugin("second", [{ host: "x.com", pathPattern: "/*/likes/*" }]),
        ],
      }),
    ).not.toThrow();

    const chooser = (host: string) => ({
      host: "accounts.example.com",
      path: "/choose",
      target: { param: "continue", filters: [{ host }] },
    });
    expect(() =>
      readObjectLinkTypes({
        ...testApp(),
        plugins: [
          plugin("first", [chooser("calendar.example.com")]),
          plugin("second", [chooser("docs.example.com")]),
        ],
      }),
    ).not.toThrow();
    expect(() =>
      readObjectLinkTypes({
        ...testApp(),
        plugins: [
          plugin("first", [chooser("calendar.example.com")]),
          plugin("second", [chooser("calendar.example.com")]),
        ],
      }),
    ).toThrow(/claim the same URLs/);
    const chooserOf = (target: Omit<ObjectLinkFilter, "target">) => ({
      host: "accounts.example.com",
      path: "/choose",
      target: { param: "continue", filters: [target] },
    });
    for (const broad of [
      { host: "*.example.com" },
      { host: "calendar.example.com" },
      { host: "calendar.example.com", pathPrefix: "/r" },
    ]) {
      expect(() =>
        readObjectLinkTypes({
          ...testApp(),
          plugins: [
            plugin("first", [chooserOf(broad)]),
            plugin("second", [
              chooserOf({ host: "calendar.example.com", path: "/r/event" }),
            ]),
          ],
        }),
      ).toThrow(/claim the same URLs/);
    }

    const configured = patchConfig(testApp(), {
      dashboard: {
        baseURL: "https://junior.example.com",
      },
    });
    expect(() =>
      readObjectLinkTypes({
        ...configured,
        plugins: [plugin("mail", [{ scheme: "mailto" }])],
      }),
    ).toThrow(/"junior\/person" and "mail\/item"/);
  });
});
