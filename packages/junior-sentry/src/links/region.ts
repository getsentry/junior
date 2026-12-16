import type { ObjectLinkContext } from "@sentry/junior-plugin-api";
import * as z from "zod";
import { SENTRY_API_DOMAINS } from "../org-read.js";
import { sentryApi, sentryData } from "./api.js";

const SENTRY_ORIGIN = "https://sentry.io";
const REGION_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const REFUSED_CACHE_TTL_MS = 60_000;

const orgSchema = z.object({
  links: z.object({ regionUrl: z.string() }).partial().nullish(),
});

function regionOrigin(org: string, regionUrl: string): string {
  const url = URL.canParse(regionUrl) ? new URL(regionUrl) : undefined;
  if (
    url?.protocol !== "https:" ||
    url.port !== "" ||
    url.pathname !== "/" ||
    !SENTRY_API_DOMAINS.includes(url.hostname)
  ) {
    throw new Error(
      `Sentry org "${org}" names a region URL that this plugin does not call`,
    );
  }
  return url.origin;
}

async function readRegionOrigin(
  ctx: ObjectLinkContext,
  org: string,
): Promise<string | null> {
  const result = await sentryApi(
    ctx.egress,
    SENTRY_ORIGIN,
    "sentry.organization.get",
  ).getOrganization({ path: { organization_id_or_slug: org } });
  const data = sentryData(result, [401, 403, 404], "org read");
  if (data === null) return null;
  const regionUrl = orgSchema.parse(data).links?.regionUrl;
  return regionUrl ? regionOrigin(org, regionUrl) : SENTRY_ORIGIN;
}

export async function sentryRegionOrigin(
  ctx: ObjectLinkContext,
  org: string,
): Promise<string | null> {
  return ctx.cache.getOrLoad(`region:${org}`, async () => {
    const origin = await readRegionOrigin(ctx, org);
    return {
      value: origin,
      ttlMs: origin ? REGION_CACHE_TTL_MS : REFUSED_CACHE_TTL_MS,
    };
  });
}
