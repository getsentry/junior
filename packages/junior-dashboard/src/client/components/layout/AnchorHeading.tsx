import { Link as LinkIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router";

import { cn } from "../../styles";

const SCROLL_GAP_REM = 2.5;
const SCROLL_GAP = `${SCROLL_GAP_REM}rem`;

const READER_INPUT = ["keydown", "pointerdown", "touchstart", "wheel"] as const;

function scrollGapPx(): number {
  const rootFontSize = getComputedStyle(document.documentElement).fontSize;
  return SCROLL_GAP_REM * parseFloat(rootFontSize);
}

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

function anchorScrollMargin(): number {
  return chromeCoverHeight() + scrollGapPx();
}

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
      if (++waits < 60) schedule();
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    const onScroll = () => {
      followed = false;
      schedule();
    };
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
  return ids ? (current ?? anchors[0]) : undefined;
}

export function anchorTitleId(anchor: string): string {
  return `${anchor}-title`;
}

export function AnchorHeading(props: {
  anchor: string;
  className?: string;
  label?: string;
  title: string;
}) {
  const { hash, key, search } = useLocation();
  useEffect(() => {
    if (hash !== `#${props.anchor}`) return;
    const heading = document.getElementById(props.anchor);
    if (!heading) return;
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
    const observer = new ResizeObserver(scroll);
    observer.observe(document.body);
    const stop = () => observer.disconnect();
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
