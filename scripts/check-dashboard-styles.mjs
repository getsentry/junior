import fs from "node:fs";
import path from "node:path";
import { readRepoFiles } from "./lib/repo-files.mjs";

const LEGACY_WHITE_TEXT_PATTERN = /text-white(?:\/\d+)?\b/;
const LEGACY_SECONDARY_TEXT_PATTERN = /text-dashboard-text-secondary/;
const ARBITRARY_TEXT_COLOR_PATTERN = /text-\[#([\da-f]{3}|[\da-f]{6})\]/gi;
const ARBITRARY_TEXT_SIZE_PATTERN =
  /(?<![\w-])(?:[a-z]{2,3}:)*text-\[(\d+(?:\.\d+)?)(rem|px|pt|pc|in|cm|mm|q|vh|vw|vmin|vmax|svh|svw|lvh|lvw|dvh|dvw)\]/g;
const ICON_GLYPH_TEXT_SIZE_PATTERN = /(?<![\w-])(?:[a-z]{2,3}:)*text-3xs\b/;
const ICON_GLYPH_TEXT_SIZE_OWNER =
  "packages/junior-dashboard/src/client/threads/ThreadIcon.tsx";
const HARDCODED_FONT_SIZE_PATTERN =
  /\bfontSize\s*=\s*["'`](\d+(?:\.\d+)?)["'`]/g;
const MIN_PRODUCT_FONT_SIZE_PX = 12;
const UTILITY_ASSERTION_PATTERN =
  /\bexpect\(.+\)\.(?:not\.)?(?:toBe|toContain|toEqual|toMatch)\([^)]*["'`](?:[a-z-]+:)*(?:bg|col-span|flex|grid|overflow|row-span|text)-/;
const CLASSIC_VIEWPORT_HEIGHT_PATTERN = /(?<!\w)100vh\b/;
const PX_BREAKPOINT_PATTERN =
  /\(\s*(?:(?:min-|max-)?(?:width|height)\s*(?::|[<>]=?)\s*\d+(?:\.\d+)?px\b|\d+(?:\.\d+)?px\s*[<>]=?\s*(?:width|height)\b)|(?<![\w-])@?(?:min|max)-\[\d+(?:\.\d+)?px\]/;
const ADDITIVE_SAFE_AREA_PATTERN =
  /calc\((?:(?!\)[\s"'`]).)*?(?:\+\s*env\(safe-area-inset-(?:top|right|bottom|left)\)|env\(safe-area-inset-(?:top|right|bottom|left)\)\s*\+)/;
const COMPOSER_SAFE_AREA_BOTTOM_PATTERN = /safe-area-inset-bottom/g;

function hasArbitraryNeutralTextColor(line) {
  return [...line.matchAll(ARBITRARY_TEXT_COLOR_PATTERN)].some((match) => {
    const value = match[1];
    const channels =
      value.length === 3
        ? [...value].map((channel) => `${channel}${channel}`)
        : value.match(/.{2}/g);
    return channels?.every((channel) => channel === channels[0]) ?? false;
  });
}

export function findNonstandardNeutralTextColors(files) {
  return files.flatMap((file) =>
    file.contents.split("\n").flatMap((line, index) => {
      const invalid =
        LEGACY_WHITE_TEXT_PATTERN.test(line) ||
        LEGACY_SECONDARY_TEXT_PATTERN.test(line) ||
        hasArbitraryNeutralTextColor(line);
      return invalid ? [`${file.path}:${index + 1}: ${line.trim()}`] : [];
    }),
  );
}

export function findArbitraryTextSizes(files) {
  return files.flatMap((file) =>
    file.contents.split("\n").flatMap((line, index) => {
      ARBITRARY_TEXT_SIZE_PATTERN.lastIndex = 0;
      return ARBITRARY_TEXT_SIZE_PATTERN.test(line)
        ? [`${file.path}:${index + 1}: ${line.trim()}`]
        : [];
    }),
  );
}

export function findIconGlyphTextSizes(files) {
  return files
    .filter((file) => file.path !== ICON_GLYPH_TEXT_SIZE_OWNER)
    .flatMap((file) =>
      file.contents
        .split("\n")
        .flatMap((line, index) =>
          ICON_GLYPH_TEXT_SIZE_PATTERN.test(line)
            ? [`${file.path}:${index + 1}: ${line.trim()}`]
            : [],
        ),
    );
}

export function findUndersizedHardcodedFontSizes(files) {
  return files.flatMap((file) =>
    file.contents.split("\n").flatMap((line, index) => {
      HARDCODED_FONT_SIZE_PATTERN.lastIndex = 0;
      const matches = [...line.matchAll(HARDCODED_FONT_SIZE_PATTERN)].filter(
        (match) => Number(match[1]) < MIN_PRODUCT_FONT_SIZE_PX,
      );
      return matches.length > 0
        ? [`${file.path}:${index + 1}: ${line.trim()}`]
        : [];
    }),
  );
}

const UI_PRIMITIVE_PATH_PATTERN = /\/client\/components\/ui\//;
const PLAIN_CONTROL_CURSOR_PATTERN =
  /(?<![\w:-])cursor-(?:default|auto)(?![\w-])/;

export function findPrimitiveCursorOverrides(files) {
  return files
    .filter((file) => UI_PRIMITIVE_PATH_PATTERN.test(file.path))
    .flatMap((file) =>
      file.contents.split("\n").flatMap((line, index) => {
        if (isCommentOnlyLine(line)) return [];
        return PLAIN_CONTROL_CURSOR_PATTERN.test(line)
          ? [`${file.path}:${index + 1}: ${line.trim()}`]
          : [];
      }),
    );
}

export function findDashboardUtilityAssertions(files) {
  return files.flatMap((file) =>
    file.contents
      .split("\n")
      .flatMap((line, index) =>
        UTILITY_ASSERTION_PATTERN.test(line)
          ? [`${file.path}:${index + 1}: ${line.trim()}`]
          : [],
      ),
  );
}

function isCommentOnlyLine(line) {
  const trimmed = line.trimStart();
  return (
    trimmed.startsWith("//") ||
    trimmed.startsWith("/*") ||
    trimmed.startsWith("*") ||
    trimmed.startsWith("{/*")
  );
}

export function findClassicViewportHeights(files) {
  return files.flatMap((file) =>
    file.contents.split("\n").flatMap((line, index) => {
      if (isCommentOnlyLine(line)) return [];
      return CLASSIC_VIEWPORT_HEIGHT_PATTERN.test(line)
        ? [`${file.path}:${index + 1}: ${line.trim()}`]
        : [];
    }),
  );
}

export function findPxBreakpoints(files) {
  return files.flatMap((file) =>
    file.contents.split("\n").flatMap((line, index) => {
      if (isCommentOnlyLine(line)) return [];
      return PX_BREAKPOINT_PATTERN.test(line)
        ? [`${file.path}:${index + 1}: ${line.trim()}`]
        : [];
    }),
  );
}

export function findAdditiveSafeAreaPadding(files) {
  return files.flatMap((file) =>
    file.contents.split("\n").flatMap((line, index) => {
      ADDITIVE_SAFE_AREA_PATTERN.lastIndex = 0;
      return ADDITIVE_SAFE_AREA_PATTERN.test(line)
        ? [`${file.path}:${index + 1}: ${line.trim()}`]
        : [];
    }),
  );
}

export function findComposerSafeAreaBottomPadding(files) {
  return files.flatMap((file) => {
    if (
      !/(?:Thread(?:Page|Workspace|Composer)|ComposerDock|ChatLayout)\.tsx$/.test(
        file.path,
      )
    ) {
      return [];
    }
    return file.contents.split("\n").flatMap((line, index) => {
      if (isCommentOnlyLine(line)) return [];
      COMPOSER_SAFE_AREA_BOTTOM_PATTERN.lastIndex = 0;
      return COMPOSER_SAFE_AREA_BOTTOM_PATTERN.test(line)
        ? [`${file.path}:${index + 1}: ${line.trim()}`]
        : [];
    });
  });
}

const NEW_UI_PATH_PATTERN = /\/client\/(?:shell|inbox)\//;
const SHARED_WITH_CLASSIC_PATH_PATTERN =
  /\/client\/inbox\/(?:InboxSidebar|InboxItemCard|InboxItemChangeRow|InboxItemDetails)\.tsx$/;
const ELLIPSIS_PATTERN =
  /(?<![\w-])(?:[a-z-]+:)*(?:truncate|text-ellipsis)(?![\w-])/;

export function findNewUiEllipsis(files) {
  return files.flatMap((file) => {
    if (
      !NEW_UI_PATH_PATTERN.test(file.path) ||
      SHARED_WITH_CLASSIC_PATH_PATTERN.test(file.path)
    ) {
      return [];
    }
    return file.contents.split("\n").flatMap((line, index) => {
      if (isCommentOnlyLine(line)) return [];
      return ELLIPSIS_PATTERN.test(line)
        ? [`${file.path}:${index + 1}: ${line.trim()}`]
        : [];
    });
  });
}

const NEUTRAL_SURFACE_LITERAL_PATTERN =
  /(?<![\w-])(?:[a-z-]+:)*!?(?:bg|border(?:-[xytrblse])?|decoration|divide|fill|outline|ring|stroke)-(?:white|black)(?![\w-])/;
const DASHBOARD_COLOR_UTILITY_PATTERN =
  /(?<![\w-])(?:[a-z-]+:)*!?(?:accent|bg|border|caret|decoration|divide|fill|from|outline|placeholder|ring|shadow|stroke|text|to|via)-dashboard-([a-z]+(?:-[a-z]+)*)/g;

export function findNeutralSurfaceLiterals(files) {
  return files.flatMap((file) =>
    file.contents
      .split("\n")
      .flatMap((line, index) =>
        NEUTRAL_SURFACE_LITERAL_PATTERN.test(line)
          ? [`${file.path}:${index + 1}: ${line.trim()}`]
          : [],
      ),
  );
}

export function dashboardColorTokens(css) {
  return new Set(
    [...css.matchAll(/--color-dashboard-([a-z]+(?:-[a-z]+)*)\s*:/g)].map(
      (match) => match[1],
    ),
  );
}

export function findUnknownDashboardColorTokens(files, tokens) {
  return files.flatMap((file) =>
    file.contents.split("\n").flatMap((line, index) => {
      const unknown = [...line.matchAll(DASHBOARD_COLOR_UTILITY_PATTERN)]
        .map((match) => match[1])
        .filter((token) => !tokens.has(token));
      return unknown.length > 0
        ? [
            `${file.path}:${index + 1}: unknown dashboard color ${unknown.join(", ")}`,
          ]
        : [];
    }),
  );
}

export async function run({ root, files: repoFiles }) {
  const read = (directory) =>
    readRepoFiles(
      root,
      repoFiles.filter(
        (file) =>
          file.startsWith(`${directory}/`) && /\.(?:ts|tsx)$/.test(file),
      ),
    );
  const files = await read("packages/junior-dashboard/src/client");
  const testFiles = await read("packages/junior-dashboard/tests");
  const tokens = dashboardColorTokens(
    fs.readFileSync(
      path.join(root, "packages/junior-dashboard/src/tailwind.css"),
      "utf8",
    ),
  );
  const checks = [
    {
      fix: "Use a dashboard text token by meaning: text-dashboard-text-solid, text-dashboard-text, text-dashboard-text-subtle, text-dashboard-text-muted, or text-dashboard-text-faint. Do not use text-white, text-dashboard-text-secondary, or gray hex text.",
      lines: findNonstandardNeutralTextColors(files),
    },
    {
      fix: "Use a dashboard surface, fill, overlay, or border token instead of raw white or black. Shadows may use black.",
      lines: findNeutralSurfaceLiterals(files),
    },
    {
      fix: "Use a color token defined in packages/junior-dashboard/src/tailwind.css. Add a new token only when no existing token has this meaning.",
      lines: findUnknownDashboardColorTokens(files, tokens),
    },
    {
      fix: "Use a named type step (text-2xs through text-4xl) chosen by role. Do not use an absolute text-[N] size.",
      lines: findArbitraryTextSizes(files),
    },
    {
      fix: "text-3xs is only for the two-letter glyph of a Conversation icon. Use text-2xs or larger.",
      lines: findIconGlyphTextSizes(files),
    },
    {
      fix: `Keep SVG and chart text at ${MIN_PRODUCT_FONT_SIZE_PX}px or larger. Make room in the layout instead of shrinking the text.`,
      lines: findUndersizedHardcodedFontSizes(files),
    },
    {
      fix: "Use dvh or the visualViewport variables from layout/VisualViewportShell instead of 100vh.",
      lines: findClassicViewportHeights(files),
    },
    {
      fix: "Write breakpoints in rem, like layoutMedia.ts and the Tailwind breakpoints, so they move with the browser font size as the layout does.",
      lines: findPxBreakpoints(files),
    },
    {
      fix: "Use max(<padding>, env(safe-area-inset-*)) instead of adding padding to the safe-area inset.",
      lines: findAdditiveSafeAreaPadding(files),
    },
    {
      fix: "threads/ComposerDock owns the bottom safe-area pad. Remove this safe-area math and let ComposerDock set it.",
      lines: findComposerSafeAreaBottomPadding(files),
    },
    {
      fix: "In the new UI, fade text that does not fit with fadeTextClass, or fadeOverflowClass and fadeWhenOverflowing, from client/textFade.ts. Do not use truncate or text-ellipsis.",
      lines: findNewUiEllipsis(files),
    },
    {
      fix: "Enabled controls show a pointer cursor through the rule in tailwind.css. Remove cursor-default or cursor-auto from this shared primitive; scope it to a state, such as disabled:cursor-default, when needed.",
      lines: findPrimitiveCursorOverrides(files),
    },
    {
      fix: "Dashboard tests must not assert CSS utility classes. Assert the visible state, role, or text, or leave the look to visual QA.",
      lines: findDashboardUtilityAssertions(testFiles),
    },
  ].filter((check) => check.lines.length > 0);
  if (checks.length === 0) return [];
  return [
    ...checks.flatMap((check) => [
      check.fix,
      ...check.lines.map((line) => `  ${line}`),
    ]),
    "Fix the design, not the match. Do not split class strings, build class names at runtime, or move values into inline styles to pass. See policies/frontend-components.md.",
  ];
}
