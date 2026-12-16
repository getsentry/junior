import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import { waitForRequestsToEnd } from "./harness";

export const desktop = { height: 900, name: "desktop", width: 1440 } as const;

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

const SCREENSHOT_STYLE = [
  "[data-dashboard-noise] { display: none !important; }",
  "video::-webkit-media-controls { display: none !important; }",
].join("\n");

const SCREENSHOT_ORIGIN = "http://127.0.0.1:3000";

const SETTLE_TIMEOUT_MS = 5_000;

const HOVER_TOOLTIP_TRIGGER =
  '[data-slot="tooltip-trigger"][data-popup-open]:not(:focus)';

const QUIET_FRAMES = 3;

const MAX_FIT_RESIZES = 3;

const SUSPENSE_TAG = 13;

type FiberRoot = { current: Fiber; pendingLanes: number };
type Fiber = {
  child: Fiber | null;
  memoizedState: unknown;
  sibling: Fiber | null;
  tag: number;
};

declare global {
  interface Window {
    __REACT_DEVTOOLS_GLOBAL_HOOK__?: Record<string, unknown> & {
      roots: Set<FiberRoot>;
    };
  }
}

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
  hover?: boolean;
  lightTheme?: boolean;
  target?: Locator;
  view?: View;
};

export async function screenshot(
  page: Page,
  name: string,
  options: ScreenshotOptions = {},
) {
  await capture(page, name, options);
  if (!options.lightTheme) return;

  const root = page.locator("html");
  await page.emulateMedia({ colorScheme: "light" });
  await expect(root).toHaveAttribute("data-theme", "light");
  await capture(page, `${name}-light`, options);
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
      await page.mouse.move(-1, -1);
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
    const image = await page.screenshot({
      animations: "disabled",
      clip: options.target ? await boxOf(options.target) : options.clip,
      fullPage: !options.clip,
      style: SCREENSHOT_STYLE,
    });
    await mkdir(SCREENSHOT_DIR, { recursive: true });
    await writeFile(path.join(SCREENSHOT_DIR, file), image);
    await restoreOrigin.evaluate((restore) => restore());
  }

  if (previous) await page.setViewportSize(previous);
}

async function fitPage(page: Page, view: ViewSize, clip: boolean) {
  await page.setViewportSize({ height: view.height, width: view.width });
  for (let resizes = 0; ; resizes += 1) {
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

async function settle(page: Page) {
  const deadline = Date.now() + SETTLE_TIMEOUT_MS;
  const remaining = () => Math.max(deadline - Date.now(), 1);
  let started: Request[] = [];
  const seen = new Set<string>();
  const keyOf = (request: Request) => `${request.method()} ${request.url()}`;
  const onStart = (request: Request) => {
    if (!seen.has(keyOf(request))) started.push(request);
  };
  const urls = (requests: Iterable<Request>) =>
    [...requests].map((request) => request.url()).join(", ") || "unknown";
  page.on("request", onStart);
  try {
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
      await Promise.allSettled([...document.fonts].map((font) => font.load()));
      await document.fonts.ready;
      await Promise.allSettled(
        [...document.images].map((image) => {
          image.loading = "eager";
          return image.decode();
        }),
      );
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
        const pending = () => {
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
