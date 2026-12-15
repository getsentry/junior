import { useLocalStorage } from "@uidotdev/usehooks";
import { useEffect, useState, useSyncExternalStore } from "react";

import { useDocumentTitleCount } from "../documentTitle";

import faviconUrl from "../../assets/junior-favicon.png";

const TAB_ICON_COUNT_STORAGE_KEY = "junior:inbox:tab-icon-count";
const ICON_SIZE = 64;
const BADGE_CIRCLE = 0.48;
const BADGE_PILL = 0.44;
const BADGE_PILL_WIDTH = 0.66;

export function useInboxTabCountSetting() {
  return useLocalStorage<boolean>(TAB_ICON_COUNT_STORAGE_KEY, true);
}

export function useInboxTabCount(count: number | undefined): void {
  const [enabled] = useInboxTabCountSetting();
  const shown = enabled ? count : undefined;
  useDocumentTitleCount(shown);
  useInboxTabIcon(shown);
}

function useInboxTabIcon(count: number | undefined): void {
  const [original] = useState(
    () => iconLink()?.getAttribute("href") ?? undefined,
  );
  const theme = useSyncExternalStore(subscribeTheme, readTheme);
  const label = !count ? undefined : count > 9 ? "9+" : String(count);

  useEffect(() => {
    const link = iconLink();
    if (!link || !original) return;
    if (!label) {
      setIconHref(link, original);
      return;
    }
    let current = true;
    drawBadgedIcon(faviconUrl, label).then(
      (href) => {
        if (current) setIconHref(link, href);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [label, original, theme]);
}

function iconLink() {
  return document.querySelector<HTMLLinkElement>('link[rel="icon"]');
}

function setIconHref(link: HTMLLinkElement, href: string) {
  if (link.getAttribute("href") !== href) link.setAttribute("href", href);
}

function subscribeTheme(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributeFilter: ["data-theme"],
    attributes: true,
  });
  return () => observer.disconnect();
}

function readTheme() {
  return document.documentElement.dataset["theme"];
}

async function drawBadgedIcon(src: string, label: string): Promise<string> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = ICON_SIZE;
  canvas.height = ICON_SIZE;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas 2D is not available");
  context.drawImage(image, 0, 0, ICON_SIZE, ICON_SIZE);

  const tokens = getComputedStyle(document.documentElement);
  const fill = tokens.getPropertyValue("--color-dashboard-accent").trim();
  const ink = tokens.getPropertyValue("--color-dashboard-ink").trim();
  const height = ICON_SIZE * (label.length > 1 ? BADGE_PILL : BADGE_CIRCLE);
  const width = label.length > 1 ? ICON_SIZE * BADGE_PILL_WIDTH : height;
  context.beginPath();
  context.roundRect(0, 0, width, height, height / 2);
  context.fillStyle = fill;
  context.fill();

  const family = getComputedStyle(document.body).fontFamily;
  const maxWidth = width - height * 0.3;
  let size = height * 0.9;
  context.font = `800 ${size}px ${family}`;
  const labelWidth = context.measureText(label).width;
  if (labelWidth > maxWidth) {
    size *= maxWidth / labelWidth;
    context.font = `800 ${size}px ${family}`;
  }
  const glyphs = context.measureText(label);
  context.fillStyle = ink;
  context.textAlign = "center";
  context.textBaseline = "alphabetic";
  context.fillText(
    label,
    width / 2,
    (height +
      glyphs.actualBoundingBoxAscent -
      glyphs.actualBoundingBoxDescent) /
      2,
  );
  return canvas.toDataURL("image/png");
}
