import assert from "node:assert/strict";
import test from "node:test";
import {
  dashboardColorTokens,
  findAdditiveSafeAreaPadding,
  findArbitraryTextSizes,
  findClassicViewportHeights,
  findComposerSafeAreaBottomPadding,
  findDashboardUtilityAssertions,
  findNeutralSurfaceLiterals,
  findNewUiEllipsis,
  findNonstandardNeutralTextColors,
  findPrimitiveCursorOverrides,
  findPxBreakpoints,
  findIconGlyphTextSizes,
  findUndersizedHardcodedFontSizes,
  findUnknownDashboardColorTokens,
} from "./check-dashboard-styles.mjs";

test("reports raw white and black surfaces", () => {
  assert.deepEqual(
    findNeutralSurfaceLiterals([
      {
        path: "src/example.tsx",
        contents: [
          'const fill = "bg-white/[0.04]";',
          'const edge = "hover:border-black/40";',
          'const row = "border-b border-b-white/[0.055]";',
          'const shadow = "shadow-black/40 bg-dashboard-fill-soft";',
        ].join("\n"),
      },
    ]),
    [
      'src/example.tsx:1: const fill = "bg-white/[0.04]";',
      'src/example.tsx:2: const edge = "hover:border-black/40";',
      'src/example.tsx:3: const row = "border-b border-b-white/[0.055]";',
    ],
  );
});

test("reports dashboard color utilities without a theme token", () => {
  const tokens = dashboardColorTokens(
    "--color-dashboard-surface-panel: #000;\n--color-dashboard-text: #fff;",
  );
  assert.deepEqual(
    findUnknownDashboardColorTokens(
      [
        {
          path: "src/example.tsx",
          contents: [
            'const missing = "bg-dashboard-surface";',
            'const known = "bg-dashboard-surface-panel/80 hover:text-dashboard-text";',
            'const data = "data-dashboard-drawer";',
          ].join("\n"),
        },
      ],
      tokens,
    ),
    ["src/example.tsx:1: unknown dashboard color surface"],
  );
});

test("reports one-off neutral text colors", () => {
  assert.deepEqual(
    findNonstandardNeutralTextColors([
      {
        path: "src/example.tsx",
        contents: [
          'const legacy = "text-white/80";',
          'const oldToken = "text-dashboard-text-secondary";',
          'const arbitrary = "text-[#aaa]";',
          'const allowed = "text-[#ff0000] text-dashboard-text-muted";',
        ].join("\n"),
      },
    ]),
    [
      'src/example.tsx:1: const legacy = "text-white/80";',
      'src/example.tsx:2: const oldToken = "text-dashboard-text-secondary";',
      'src/example.tsx:3: const arbitrary = "text-[#aaa]";',
    ],
  );
});

test("reports assertions against CSS utility strings", () => {
  assert.deepEqual(
    findDashboardUtilityAssertions([
      {
        path: "tests/example.test.tsx",
        contents: [
          'expect(html).toContain("grid-cols-2");',
          'expect(html).not.toMatch("lg:flex-row");',
          'expect(html).toContain("visible product text");',
        ].join("\n"),
      },
    ]),
    [
      'tests/example.test.tsx:1: expect(html).toContain("grid-cols-2");',
      'tests/example.test.tsx:2: expect(html).not.toMatch("lg:flex-row");',
    ],
  );
});

test("reports absolute arbitrary text sizes and allows relative em", () => {
  assert.deepEqual(
    findArbitraryTextSizes([
      {
        path: "src/example.tsx",
        contents: [
          'const tooSmall = "font-mono text-[0.54rem] uppercase";',
          'const responsive = "sm:text-[12px] text-dashboard-text";',
          'const allowedNamed = "text-xs text-sm text-base";',
          'const allowedRelative = "font-mono text-[0.9em] text-cyan-50";',
          'const allowedHeading = props.level <= 2 ? "text-[1.05em]" : "text-[1em]";',
        ].join("\n"),
      },
    ]),
    [
      'src/example.tsx:1: const tooSmall = "font-mono text-[0.54rem] uppercase";',
      'src/example.tsx:2: const responsive = "sm:text-[12px] text-dashboard-text";',
    ],
  );
});

test("reports the Conversation icon glyph size outside the Conversation icon", () => {
  const contents = 'const glyph = "text-3xs tracking-tighter";';
  assert.deepEqual(
    findIconGlyphTextSizes([
      {
        path: "packages/junior-dashboard/src/client/conversations/ConversationIcon.tsx",
        contents,
      },
      { path: "src/example.tsx", contents },
      { path: "src/badge.tsx", contents: 'const badge = "md:text-3xs";' },
      { path: "src/named.tsx", contents: 'const label = "text-2xs";' },
    ]),
    [
      'src/example.tsx:1: const glyph = "text-3xs tracking-tighter";',
      'src/badge.tsx:1: const badge = "md:text-3xs";',
    ],
  );
});

test("reports hardcoded font sizes below the 12px floor", () => {
  assert.deepEqual(
    findUndersizedHardcodedFontSizes([
      {
        path: "src/chart.tsx",
        contents: [
          '<text fontSize="9">axis</text>',
          '<text fontSize="11">still small</text>',
          '<text fontSize="12">floor</text>',
          '<text fontSize="13">ok</text>',
        ].join("\n"),
      },
    ]),
    [
      'src/chart.tsx:1: <text fontSize="9">axis</text>',
      'src/chart.tsx:2: <text fontSize="11">still small</text>',
    ],
  );
});

test("reports classic 100vh and allows dvh", () => {
  assert.deepEqual(
    findClassicViewportHeights([
      {
        path: "src/shell.tsx",
        contents: [
          'const bad = "min-h-[calc(100vh-5rem)]";',
          'const ok = "h-[100dvh] min-h-[var(--dashboard-viewport-height)]";',
          "// note about 100vh stays a comment",
          "/* fallback: 100vh */",
          '{/* className="h-[100vh]" */}',
          " * JSDoc 100vh continuation",
        ].join("\n"),
      },
    ]),
    ['src/shell.tsx:1: const bad = "min-h-[calc(100vh-5rem)]";'],
  );
});

test("reports px breakpoints and allows rem", () => {
  assert.deepEqual(
    findPxBreakpoints([
      {
        path: "src/media.ts",
        contents: [
          'const a = "(min-width: 1280px)";',
          'const b = "(width >= 768px) and (hover: hover)";',
          'const c = "(900px <= width)";',
          'const d = "hidden min-[900px]:block @max-[448px]/chat:hidden";',
          'const ok = "(min-width: 80rem) and (width >= 48rem)";',
          'const okClass = "min-w-[320px] max-h-[8px] h-[8px] @min-[62rem]/chat:flex";',
          'const okStyle = "width: 24px; max-width: 720px";',
          "// (min-width: 1280px) in a comment",
        ].join("\n"),
      },
    ]),
    [
      'src/media.ts:1: const a = "(min-width: 1280px)";',
      'src/media.ts:2: const b = "(width >= 768px) and (hover: hover)";',
      'src/media.ts:3: const c = "(900px <= width)";',
      'src/media.ts:4: const d = "hidden min-[900px]:block @max-[448px]/chat:hidden";',
    ],
  );
});

test("reports additive safe-area padding and allows max()", () => {
  assert.deepEqual(
    findAdditiveSafeAreaPadding([
      {
        path: "src/composer.tsx",
        contents: [
          'const stacked = "pb-[calc(0.375rem+env(safe-area-inset-bottom))]";',
          'const stackedReverse = "pb-[calc(env(safe-area-inset-bottom)+0.375rem)]";',
          'const ok = "pb-[max(0.375rem,env(safe-area-inset-bottom))]";',
        ].join("\n"),
      },
    ]),
    [
      'src/composer.tsx:1: const stacked = "pb-[calc(0.375rem+env(safe-area-inset-bottom))]";',
      'src/composer.tsx:2: const stackedReverse = "pb-[calc(env(safe-area-inset-bottom)+0.375rem)]";',
    ],
  );
});

test("reports composer footers that reintroduce bottom safe-area math", () => {
  assert.deepEqual(
    findComposerSafeAreaBottomPadding([
      {
        path: "src/client/conversations/ConversationPage.tsx",
        contents: [
          'const bad = "pb-[max(0.5rem,env(safe-area-inset-bottom))]";',
          "// ComposerDock owns --dashboard-composer-dock-padding",
          "className={cn(",
          '  "px-2",',
          '  "pb-[var(--dashboard-composer-dock-padding,0.375rem)]",',
          ")}",
        ].join("\n"),
      },
      {
        path: "src/client/components/Drawer.tsx",
        contents:
          'const okElsewhere = "pb-[max(1rem,env(safe-area-inset-bottom))]";',
      },
    ]),
    [
      'src/client/conversations/ConversationPage.tsx:1: const bad = "pb-[max(0.5rem,env(safe-area-inset-bottom))]";',
    ],
  );
});

test("reports ellipsis truncation in the new UI only", () => {
  const contents = [
    '<span className="min-w-0 truncate">',
    '<span className="md:truncate">',
    '<p className="text-ellipsis">',
    "{data.truncated ? <Notice /> : null}",
    "// A long title truncates here.",
  ].join("\n");
  assert.deepEqual(
    findNewUiEllipsis([
      { path: "src/client/shell/Row.tsx", contents },
      { path: "src/client/classic/Row.tsx", contents },
      { path: "src/client/inbox/InboxItemCard.tsx", contents },
      { path: "src/client/shell/inbox/InboxItemCard.tsx", contents },
    ]),
    [
      "src/client/shell/Row.tsx",
      "src/client/shell/inbox/InboxItemCard.tsx",
    ].flatMap((path) => [
      `${path}:1: <span className="min-w-0 truncate">`,
      `${path}:2: <span className="md:truncate">`,
      `${path}:3: <p className="text-ellipsis">`,
    ]),
  );
});

test("reports plain cursor overrides in shared UI primitives", () => {
  assert.deepEqual(
    findPrimitiveCursorOverrides([
      {
        path: "packages/junior-dashboard/src/client/components/ui/menu.tsx",
        contents: [
          'const item = "flex cursor-default items-center";',
          'const auto = "cursor-auto";',
          'const ok = "disabled:cursor-default data-disabled:cursor-auto cursor-text";',
          "// cursor-default in a comment",
        ].join("\n"),
      },
      {
        path: "packages/junior-dashboard/src/client/inbox/Row.tsx",
        contents: 'const detail = "cursor-default";',
      },
    ]),
    [
      'packages/junior-dashboard/src/client/components/ui/menu.tsx:1: const item = "flex cursor-default items-center";',
      'packages/junior-dashboard/src/client/components/ui/menu.tsx:2: const auto = "cursor-auto";',
    ],
  );
});
