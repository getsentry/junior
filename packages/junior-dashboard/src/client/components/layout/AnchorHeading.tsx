import { Link as LinkIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";

import { cn } from "../../styles";

// Space between the sticky chrome and the heading. It also clears the card
// padding above a card heading, which is in rem, so this is in rem too.
const SCROLL_GAP_REM = 2.5;
const SCROLL_GAP = `${SCROLL_GAP_REM}rem`;

// Input that means the reader moves the page themselves.
const READER_INPUT = ["keydown", "pointerdown", "touchstart", "wheel"] as const;

function scrollGapPx(): number {
  const rootFontSize = getComputedStyle(document.documentElement).fontSize;
  return SCROLL_GAP_REM * parseFloat(rootFontSize);
}

/**
 * How much of the page top the sticky chrome covers. Its height changes with
 * the header and page links, and a banner floats below it, so measure both.
 */
function chromeCoverHeight(): number {
  const chrome = document
    .querySelector("[data-dashboard-chrome]")
    ?.getBoundingClientRect();
  if (!chrome) return 0;
  const banner = document
    .querySelector("[data-dashboard-chrome-banner]")
    ?.getBoundingClientRect();
  return Math.max(chrome.height, (banner?.bottom ?? 0) - chrome.top);
}

/** How far below the viewport top a followed heading lands. */
function anchorScrollMargin(): number {
  return chromeCoverHeight() + scrollGapPx();
}

/**
 * Track which of `anchors` the reader is in: the last heading that has
 * scrolled up to where a followed link puts it, else the first. A hash that
 * names one marks it at once. At the end of the page, where short sections
 * cannot reach that line, the hash's section wins if it shows, else the last.
 */
export function useCurrentAnchor(
  anchors: readonly string[],
): string | undefined {
  const { hash } = useLocation();
  const [current, setCurrent] = useState<string>();
  const ids = anchors.join(" ");
  useEffect(() => {
    if (!ids) return;
    const list = ids.split(" ");
    const target = hash.slice(1);
    let frame = 0;
    let waits = 0;
    // Until the reader or the heading's own scroll moves the page, the
    // hash's section stays marked while it shows: `scrollIntoView` runs
    // after the first frames, and fires no scroll when the heading is
    // already on screen.
    let followed = list.includes(target);
    const update = () => {
      frame = 0;
      const margin = anchorScrollMargin();
      const line = margin + 1;
      const chromeBottom = margin - scrollGapPx();
      const page = document.scrollingElement;
      const atEnd =
        page !== null &&
        page.scrollHeight > window.innerHeight &&
        window.scrollY + window.innerHeight >= page.scrollHeight - 2;
      if (followed) {
        const top = document
          .getElementById(target)
          ?.getBoundingClientRect().top;
        if (top === undefined) {
          if (++waits < 60) schedule();
          return;
        }
        if (top >= chromeBottom && top < window.innerHeight) {
          setCurrent(target);
          return;
        }
      }
      let next: string | undefined;
      for (const id of list) {
        const top = document.getElementById(id)?.getBoundingClientRect().top;
        if (top === undefined) continue;
        if (next === undefined || top <= line) next = id;
        const shows = top >= chromeBottom && top < window.innerHeight;
        if (atEnd && id === target && shows) {
          setCurrent(id);
          return;
        }
        if (atEnd) next = id;
      }
      if (next !== undefined) {
        setCurrent(next);
        return;
      }
      // The headings have not mounted yet. Their mount fires no scroll or
      // resize, so look again on the next frames.
      if (++waits < 60) schedule();
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const onScroll = () => {
      followed = false;
      schedule();
    };
    // A new page drops the old page's section; the hash's section shows
    // at once, else the first one.
    setCurrent(list.includes(target) ? target : undefined);
    schedule();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", schedule);
    };
  }, [hash, ids]);
  // Before the headings mount, the page opens at its first section.
  return ids ? (current ?? anchors[0]) : undefined;
}

/** Id of the title text, for `aria-labelledby` on the section. */
export function anchorTitleId(anchor: string): string {
  return `${anchor}-title`;
}

/**
 * Render a section heading that people can link to with `#anchor`. The page
 * scrolls to the heading when the URL hash names it.
 */
export function AnchorHeading(props: {
  anchor: string;
  className?: string;
  /** Name the link when the title is a changing value, such as a total. */
  label?: string;
  title: string;
}) {
  const { hash, key, search } = useLocation();
  useEffect(() => {
    if (hash !== `#${props.anchor}`) return;
    const heading = document.getElementById(props.anchor);
    if (!heading) return;
    // Where the heading sat after the last scroll, and the page height then.
    let settled = { height: 0, top: 0 };
    const scroll = () => {
      heading.style.scrollMarginTop = `calc(${chromeCoverHeight()}px + ${SCROLL_GAP})`;
      heading.scrollIntoView();
      settled = {
        height: document.body.offsetHeight,
        top: heading.getBoundingClientRect().top,
      };
    };
    scroll();
    // Sections above can still load and grow, which pushes the heading down.
    // Keep it in view until the reader takes over.
    const observer = new ResizeObserver(scroll);
    observer.observe(document.body);
    const stop = () => observer.disconnect();
    // A scroll at the same page height moved the heading, so the reader
    // scrolled, for example with the scrollbar. After growth, the observer
    // scrolls back.
    const onScroll = () => {
      if (document.body.offsetHeight !== settled.height) return;
      if (Math.abs(heading.getBoundingClientRect().top - settled.top) > 1) {
        stop();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    for (const type of READER_INPUT) {
      window.addEventListener(type, stop, { passive: true });
    }
    return () => {
      stop();
      window.removeEventListener("scroll", onScroll);
      for (const type of READER_INPUT) window.removeEventListener(type, stop);
    };
    // `key` changes when someone follows the same anchor again.
  }, [hash, key, props.anchor]);

  const titleId = anchorTitleId(props.anchor);
  return (
    <h2
      aria-labelledby={titleId}
      className={cn("group/anchor", props.className)}
      id={props.anchor}
    >
      <span id={titleId}>{props.title}</span>
      <Link
        aria-label={`Link to ${props.label ?? props.title}`}
        className="ml-2 inline-flex rounded-sm align-middle text-dashboard-text-muted opacity-0 transition-opacity group-hover/anchor:opacity-100 hover:text-dashboard-text focus-visible:opacity-100 pointer-coarse:opacity-100 motion-reduce:transition-none"
        to={{ hash: props.anchor, search }}
      >
        <LinkIcon aria-hidden="true" size={14} />
      </Link>
    </h2>
  );
}
