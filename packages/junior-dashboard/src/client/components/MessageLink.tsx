import type { ComponentProps } from "react";
import { Link, useHref } from "react-router";

import { THREAD_PATH } from "../threads/threadRoutes";
import { OutboundLink } from "./OutboundLink";

export function MessageLink({
  href,
  icon,
  ...props
}: Omit<ComponentProps<"a">, "href" | "rel" | "target"> & {
  href: string;
  icon?: boolean | undefined;
}) {
  const basename = useHref("/");
  if (otherSite(href)) {
    return icon ? (
      <OutboundLink {...props} href={href} />
    ) : (
      <a {...props} href={href} rel="noreferrer" target="_blank" />
    );
  }
  const to = dashboardRoute(href, basename);
  return to ? <Link {...props} to={to} /> : <a {...props} href={href} />;
}

function otherSite(href: string): boolean {
  if (!URL.canParse(href)) return false;
  const url = new URL(href);
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return url.origin !== globalThis.location?.origin;
}

function dashboardRoute(href: string, basename: string): string | undefined {
  const origin = globalThis.location?.origin;
  if (!origin || !URL.canParse(href)) return undefined;
  const url = new URL(href);
  if (url.origin !== origin) return undefined;
  const base = basename.replace(/\/$/, "");
  if (base && !url.pathname.startsWith(`${base}/`)) return undefined;
  const path = url.pathname.slice(base.length);
  if (!THREAD_PATH.test(path)) return undefined;
  return `${path}${url.search}${url.hash}`;
}
