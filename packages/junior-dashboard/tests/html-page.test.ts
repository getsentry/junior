// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import {
  HTML_PAGE_CSP,
  HTML_PAGE_MAX_BYTES,
  HTML_PAGE_MESSAGE_SOURCE,
  htmlPageLinkUrl,
  htmlPageSrcdoc,
  htmlPageTitle,
  isHtmlPageAttachment,
  readHtmlPageMessage,
} from "../src/client/threads/htmlPage";

const theme = {
  background: "#0c0c0e",
  border: "rgb(255 255 255 / 0.1)",
  colorScheme: "dark",
  link: "#ddd3ff",
  muted: "#a1a1aa",
  surface: "#101013",
  text: "#f4f4f5",
};

describe("HTML pages", () => {
  it.each([
    ["page.html", "application/octet-stream", 10, true],
    ["page", "text/html; charset=utf-8", 10, true],
    ["page.htm", "text/plain", 10, true],
    ["page.html", "text/html", 0, false],
    ["page.html", "text/html", HTML_PAGE_MAX_BYTES + 1, false],
    ["notes.txt", "text/plain", 10, false],
  ])(
    "treats %s (%s, %i bytes) as a page: %s",
    (filename, contentType, bytes, page) => {
      expect(isHtmlPageAttachment({ bytes, contentType, filename })).toBe(page);
    },
  );

  it("puts the CSP before any page markup", () => {
    const srcdoc = htmlPageSrcdoc(
      "<!doctype html><html><script>fetch('/x')</script><head></head></html>",
      { frameId: "f", theme },
    );
    expect(
      srcdoc.startsWith(
        `<!doctype html><meta http-equiv="Content-Security-Policy" content="${HTML_PAGE_CSP}">`,
      ),
    ).toBe(true);
    expect(srcdoc.indexOf("Content-Security-Policy")).toBeLessThan(
      srcdoc.indexOf("fetch('/x')"),
    );
  });

  it("reads only messages from its own frame", () => {
    const message = { source: HTML_PAGE_MESSAGE_SOURCE, frame: "a" };
    expect(
      readHtmlPageMessage({ ...message, type: "height", height: 120 }, "a"),
    ).toEqual({ ...message, type: "height", height: 120 });
    expect(
      readHtmlPageMessage({ ...message, type: "height", height: 120 }, "b"),
    ).toBeUndefined();
    expect(
      readHtmlPageMessage({ ...message, type: "height", height: "1" }, "a"),
    ).toBeUndefined();
  });

  it.each([
    ["https://example.com/a", "https://example.com/a"],
    ["http://example.com/", "http://example.com/"],
    ["javascript:alert(1)", undefined],
    ["data:text/html,<p>", undefined],
  ])("opens %s as %s", (href, url) => {
    expect(htmlPageLinkUrl(href)).toBe(url);
  });

  it.each([
    ["<title> Options </title><h1>Heading</h1>", "Options"],
    ["<h2>Release <em>checklist</em></h2>", "Release checklist"],
    ["<p>No heading</p>", undefined],
  ])("titles %s as %s", (html, title) => {
    expect(htmlPageTitle(html)).toBe(title);
  });
});
