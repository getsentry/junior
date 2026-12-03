import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import { waitForRequestsToEnd } from "./harness";

/** Default desktop browser size for route shots. */
export const desktop = { height: 900, name: "desktop", width: 1440 } as const;

/** Default mobile browser size for route shots. */
export const mobile = { height: 844, name: "mobile", width: 390 } as const;

type View = "desktop" | "mobile";

type ViewSize = {
  height: number;
  name: string;
  width: number;
};

const VIEWS: Record<View, ViewSize> = {
  desktop,
  mobile,
};

const SCREENSHOT_DIR = path.resolve(".playwright/junior-dashboard/screenshots");

// The full-screen noise texture rasterizes slightly differently on each run.
// Hide it so visual review only reports real changes.
const SCREENSHOT_STYLE = [
  "[data-dashboard-noise] { display: none !important; }",
  // Native video controls are browser UI. Their loading spinner fades out on
  // its own clock after the video loads, so each run caught it at another
  // angle.
  "video::-webkit-media-controls { display: none !important; }",
].join("\n");

// Each worker's dashboard server listens on a random port. Pages that show
// the dashboard URL, such as the MCP settings, show this origin instead.
const SCREENSHOT_ORIGIN = "http://127.0.0.1:3000";

// The page has this long to go still before a shot fails. Every wait in
// settle shares it.
const SETTLE_TIMEOUT_MS = 5_000;

// A trigger whose tooltip is open, less one that keyboard focus holds open.
const HOVER_TOOLTIP_TRIGGER =
  '[data-slot="tooltip-trigger"][data-popup-open]:not(:focus)';

// Frames in a row with no DOM change, scroll, or React work before the page
// counts as still. React commits, chart resizes, and scroll restores land
// within a frame or two of the change that causes them.
const QUIET_FRAMES = 3;

// Resizes to the page height before a shot fails. One resize fits most
// pages. A second fits a page that a tall viewport makes taller.
const MAX_FIT_RESIZES = 3;

// React fiber tag of a Suspense boundary. React reveals a boundary's content
// up to 300ms after its fallback last showed, so the DOM can sit still that
// long before it changes.
const SUSPENSE_TAG = 13;

/** The parts of a React root that settle reads. */
type FiberRoot = { current: Fiber; pendingLanes: number };
type Fiber = {
  child: Fiber | null;
  memoizedState: unknown;
  sibling: Fiber | null;
  tag: number;
};

declare global {
  interface Window {
    /** React reports each commit here. See `trackReactRoots`. */
    __REACT_DEVTOOLS_GLOBAL_HOOK__?: Record<string, unknown> & {
      roots: Set<FiberRoot>;
    };
  }
}

/**
 * Collect the page's React roots, so a shot waits until React has no work
 * left: no scheduled render, and no Suspense boundary that shows its
 * fallback. React reports each commit to the DevTools hook, also in
 * production builds. Call it before the page loads.
 */
export async function trackReactRoots(page: Page) {
  await page.addInitScript(() => {
    const roots = new Set<FiberRoot>();
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      checkDCE() {},
      inject: () => 1,
      isDisabled: false,
      onCommitFiberRoot(_renderer: number, root: FiberRoot) {
        roots.add(root);
      },
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      renderers: new Map(),
      roots,
      supportsFiber: true,
    };
  });
}

type ScreenshotOptions = {
  clip?: {
    height: number;
    width: number;
    x: number;
    y: number;
  };
  /**
   * Keep the pointer where it is, for a shot of what it is on, such as a
   * tooltip or hover card. Set the view's size first: a resize moves it off.
   */
  hover?: boolean;
  /** Also save `{name}-light__{view}.png` in the light theme. */
  lightTheme?: boolean;
  target?: Locator;
  view?: View;
};

/**
 * Save a loaded page image for visual review.
 * Writes `{name}__desktop.png` and `{name}__mobile.png` by default.
 * Pass `view` to save only one size. Pass `target` to save only one element.
 * Pass `lightTheme` to also save light theme copies.
 */
export async function screenshot(
  page: Page,
  name: string,
  options: ScreenshotOptions = {},
) {
  await capture(page, name, options);
  if (!options.lightTheme) return;

  // The theme script follows the system color scheme while no choice is saved.
  const root = page.locator("html");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveAttribute("data-theme", "light");
  await capture(page, `${name}-light`, options);
  // Restore the dark default from playwright.config.ts.
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(root).toHaveAttribute("data-theme", "dark");
}

async function capture(page: Page, name: string, options: ScreenshotOptions) {
  const previous = page.viewportSize();
  const views = options.view ? [VIEWS[options.view]] : [desktop, mobile];

  for (const view of views) {
    const size = page.viewportSize();
    const resize = size?.width !== view.width || size.height !== view.height;
    if (!options.hover || resize) {
      // An earlier click or hover, or a resize that moves the page under the
      // pointer, leaves an element under it that shows its hover state or
      // tooltip. Move the pointer off the page, which sends mouseleave.
      await page.mouse.move(-1, -1);
      // A tooltip closes on a timer after the pointer leaves, and no DOM
      // change marks that wait, so settle can end before it closes.
      await expect(page.locator(HOVER_TOOLTIP_TRIGGER)).toHaveCount(0, {
        timeout: SETTLE_TIMEOUT_MS,
      });
    }
    await fitPage(page, view, Boolean(options.clip));
    const restoreOrigin = await page.evaluateHandle((origin) => {
      const changed: Array<[Text, string]> = [];
      const walker = document.createTreeWalker(
        document.body,
        NodeFilter.SHOW_TEXT,
      );
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.nodeValue ?? "";
        if (!text.includes(location.origin)) continue;
        changed.push([node as Text, text]);
        node.nodeValue = text.replaceAll(location.origin, origin);
      }
      return () => {
        for (const [node, text] of changed) node.nodeValue = text;
      };
    }, SCREENSHOT_ORIGIN);
    const file = `${name}__${view.name}.png`;
    // Element shots clip a full-page capture. A plain element shot scrolls
    // the element into view, where sticky page chrome can cover it.
    const image = await page.screenshot({
      animations: "disabled",
      clip: options.target ? await boxOf(options.target) : options.clip,
      fullPage: !options.clip,
      style: SCREENSHOT_STYLE,
    });
    await mkdir(SCREENSHOT_DIR, { recursive: true });
    await writeFile(path.join(SCREENSHOT_DIR, file), image);
    // Later steps of the spec read the real URL.
    await restoreOrigin.evaluate((restore) => restore());
  }

  if (previous) await page.setViewportSize(previous);
}

/**
 * Make the viewport as tall as the page, so the capture fits it. Chrome
 * resizes a page that does not fit during the capture, and its resize
 * handlers run first: charts shrink to a few pixels, and a pinned transcript
 * scrolls. Measure the page only after it settles at each size.
 */
async function fitPage(page: Page, view: ViewSize, clip: boolean) {
  await page.setViewportSize({ height: view.height, width: view.width });
  for (let resizes = 0; ; resizes += 1) {
    // Media query listeners hear of a resize a frame later. Until React
    // renders for the new width, the page can be taller than it will be. The
    // height counts the viewport, so a fit to it never shrinks back.
    await settle(page);
    if (clip) return;
    const height = Math.max(view.height, await page.evaluate(pageHeight));
    if (height === page.viewportSize()?.height) return;
    if (resizes === MAX_FIT_RESIZES) {
      throw new Error(
        `The page kept changing height with the viewport after ${MAX_FIT_RESIZES} resizes.`,
      );
    }
    await page.setViewportSize({ height, width: view.width });
  }
}

/** Page height as Playwright measures it for a full-page capture. */
function pageHeight() {
  const { body, documentElement: root } = document;
  return Math.max(
    body.scrollHeight,
    root.scrollHeight,
    body.offsetHeight,
    root.offsetHeight,
    body.clientHeight,
    root.clientHeight,
  );
}

/** Page box of an element, in whole pixels. */
async function boxOf(target: Locator) {
  return target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      height: Math.round(box.height),
      width: Math.round(box.width),
      x: Math.round(box.x + window.scrollX),
      y: Math.round(box.y + window.scrollY),
    };
  });
}

/**
 * Wait until the page is done: no request in flight, every font, image, and
 * first video frame loaded, no React work left, and no DOM change or scroll
 * for a few frames.
 * A page that does not get there within a few seconds fails the test here,
 * not later as a Frameshift change on an unrelated pull request.
 */
async function settle(page: Page) {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  const remaining = () => Math.max(deadline - Date.now(), 1);
  let started: Request[] = [];
  // A live page polls, and a poll for a read that already loaded in this
  // settle shows nothing new. Only a read the page has not made yet waits
  // for another round, or a poll every second keeps the page from settling.
  const seen = new Set<string>();
  const keyOf = (request: Request) => `${request.method()} ${request.url()}`;
  const onStart = (request: Request) => {
    if (!seen.has(keyOf(request))) started.push(request);
  };
  const urls = (requests: Iterable<Request>) =>
    [...requests].map((request) => request.url()).join(", ") || "unknown";
  page.on("request", onStart);
  try {
    // A commit can start a fetch, such as a list that loads when it first
    // shows. Wait again for what that fetch renders.
    do {
      if (started.length > 0 && Date.now() >= deadline) {
        throw new Error(
          `The page kept starting requests for ${SETTLE_TIMEOUT_MS}ms: ${urls(started)}`,
        );
      }
      for (const request of started) seen.add(keyOf(request));
      started = [];
      await waitForRequestsToEnd(page, remaining());
      await loadAssets(page, remaining());
      await waitForStill(page, remaining());
    } while (started.length > 0);
  } finally {
    page.off("request", onStart);
  }
}

async function loadAssets(page: Page, timeout: number) {
  const loaded = await page.evaluate(async (timeout) => {
    const assets = (async () => {
      // fonts.ready only waits for faces the page has already requested. A
      // late web font swap changes text width and layout, so load every face.
      await Promise.allSettled([...document.fonts].map((font) => font.load()));
      await document.fonts.ready;
      // Full-page captures include offscreen images. Start lazy loads before
      // decoding, and let failed images render their fallback in the capture.
      await Promise.allSettled(
        [...document.images].map((image) => {
          image.loading = "eager";
          return image.decode();
        }),
      );
      // A video without its first frame is an empty box. With
      // preload="metadata" the browser may never load that frame, so ask
      // for the full load, as with the lazy images above.
      await Promise.allSettled(
        [...document.querySelectorAll("video")]
          .filter(
            (video) =>
              video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA &&
              !video.error,
          )
          .map(
            (video) =>
              new Promise((resolve) => {
                video.preload = "auto";
                video.addEventListener("loadeddata", resolve, { once: true });
                video.addEventListener("error", resolve, { once: true });
              }),
          ),
      );
      return true;
    })();
    return Promise.race([
      assets,
      new Promise<false>((resolve) =>
        setTimeout(() => resolve(false), timeout),
      ),
    ]);
  }, timeout);
  if (!loaded) {
    throw new Error(
      `Fonts, images, or videos were still loading after ${SETTLE_TIMEOUT_MS}ms.`,
    );
  }
}

/**
 * Wait for frames in a row in which nothing can still change the page: no
 * DOM change, scroll, jump mark, or React work. Finish each animation that
 * ends, as the capture would. Throws with what kept the page busy, so the
 * spec can wait for what moves it.
 */
async function waitForStill(page: Page, timeout: number) {
  const busy = await page.evaluate(
    ({ frames, suspenseTag, timeout }) =>
      new Promise<string | null>((resolve) => {
        const roots = window.__REACT_DEVTOOLS_GLOBAL_HOOK__?.roots;
        if (!roots) {
          resolve("no React hook: the page fixture installs it before load");
          return;
        }
        let last: string | null = null;
        let quiet = 0;
        const changed = (target: EventTarget | null) => {
          quiet = 0;
          last =
            target instanceof Element
              ? `DOM change at ${
                  target.id
                    ? `#${target.id}`
                    : `${target.tagName.toLowerCase()}.${[...target.classList].slice(0, 3).join(".")}`
                }`
              : "DOM change";
        };
        // Why the page is not still in this frame, or null.
        const pending = () => {
          // A jump marks the row it lands on for a moment on a real timer,
          // so a shot could catch the mark in one view and miss it in the
          // next. Menus also set data-highlighted on the active item, and
          // keep it.
          if (
            document.querySelector(
              "[data-transcript-seq][data-highlighted], [data-inbox-item-ask][data-highlighted]",
            )
          ) {
            return "a jump mark (data-highlighted) still shows";
          }
          for (const root of roots) {
            if (root.pendingLanes !== 0) {
              return `React has scheduled work (lanes ${root.pendingLanes.toString(2)})`;
            }
            const fibers = [root.current];
            for (let fiber = fibers.pop(); fiber; fiber = fibers.pop()) {
              if (fiber.tag === suspenseTag && fiber.memoizedState !== null) {
                return "a Suspense boundary still shows its fallback";
              }
              if (fiber.child) fibers.push(fiber.child);
              if (fiber.sibling) fibers.push(fiber.sibling);
            }
          }
          return null;
        };
        const observer = new MutationObserver((records) => {
          for (const record of records) changed(record.target);
        });
        observer.observe(document.documentElement, {
          attributes: true,
          characterData: true,
          childList: true,
          subtree: true,
        });
        const onScroll = (event: Event) => changed(event.target);
        document.addEventListener("scroll", onScroll, true);
        const done = (result: string | null) => {
          observer.disconnect();
          document.removeEventListener("scroll", onScroll, true);
          clearTimeout(timer);
          resolve(result);
        };
        const timer = setTimeout(() => done(last ?? "unknown"), timeout);
        const frame = () => {
          for (const animation of document.getAnimations()) {
            const { endTime } = animation.effect?.getComputedTiming() ?? {};
            if (animation.playState === "running" && endTime !== Infinity) {
              animation.finish();
            }
          }
          const reason = pending();
          if (reason) {
            quiet = 0;
            last = reason;
          } else {
            quiet += 1;
          }
          if (quiet > frames) done(null);
          else requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      }),
    { frames: QUIET_FRAMES, suspenseTag: SUSPENSE_TAG, timeout },
  );
  if (busy) {
    throw new Error(
      `The page was still changing after ${SETTLE_TIMEOUT_MS}ms. Last: ${busy}`,
    );
  }
}
