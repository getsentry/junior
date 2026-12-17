import type { HeartbeatHookContext } from "@sentry/junior-plugin-api";
import pLimit from "p-limit";
import * as z from "zod";

export const CLOUD_IDENTITY_DOMAIN = "cloudidentity.googleapis.com";
export const GOOGLE_GROUPS_PLUGIN = "google-groups";
const PAGE_SIZE = "1000";
const MAX_PAGES = 100;
const GROUP_SYNC_CONCURRENCY = 2;

const lookupSchema = z.object({ name: z.string().regex(/^groups\/[^/]+$/) });
const membershipsSchema = z.object({
  memberships: z
    .array(
      z.object({
        preferredMemberKey: z
          .array(z.object({ id: z.string(), namespace: z.string().optional() }))
          .optional(),
      }),
    )
    .optional(),
  nextPageToken: z.string().optional(),
});

async function cloudIdentityGet<T>(
  ctx: Pick<HeartbeatHookContext, "egress">,
  input: {
    operation: string;
    path: string;
    query: Record<string, string>;
    schema: z.ZodType<T>;
  },
): Promise<T> {
  const url = new URL(`https://${CLOUD_IDENTITY_DOMAIN}${input.path}`);
  for (const [key, value] of Object.entries(input.query)) {
    url.searchParams.set(key, value);
  }
  const response = await ctx.egress.fetch({
    operation: input.operation,
    provider: GOOGLE_GROUPS_PLUGIN,
    request: new Request(url, { headers: { Accept: "application/json" } }),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      `Google ${input.operation} failed with HTTP ${response.status}${detail ? `: ${detail.slice(0, 500)}` : ""}`,
    );
  }
  return input.schema.parse(await response.json());
}

async function readGroupMemberEmails(
  ctx: Pick<HeartbeatHookContext, "egress">,
  group: string,
): Promise<string[]> {
  const { name } = await cloudIdentityGet(ctx, {
    operation: "google.groups.lookup",
    path: "/v1/groups:lookup",
    query: { "groupKey.id": group },
    schema: lookupSchema,
  });
  const emails: string[] = [];
  let pageToken = "";
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query: Record<string, string> = { pageSize: PAGE_SIZE };
    if (pageToken) query["pageToken"] = pageToken;
    // oxlint-disable-next-line no-await-in-loop -- Each page needs the token from the page before.
    const body = await cloudIdentityGet(ctx, {
      operation: "google.groups.memberships.searchTransitive",
      path: `/v1/${name}/memberships:searchTransitiveMemberships`,
      query,
      schema: membershipsSchema,
    });
    for (const membership of body.memberships ?? []) {
      for (const key of membership.preferredMemberKey ?? []) {
        if (!key.namespace) emails.push(key.id);
      }
    }
    pageToken = body.nextPageToken ?? "";
    if (!pageToken) return emails;
  }
  throw new Error(
    `Google group ${group} has more than ${MAX_PAGES} pages of members`,
  );
}

export async function syncGoogleGroups(
  ctx: Pick<HeartbeatHookContext, "directoryGroups" | "egress">,
): Promise<void> {
  const groups = await ctx.directoryGroups.listDue();
  const limit = pLimit(GROUP_SYNC_CONCURRENCY);
  const results = await Promise.allSettled(
    groups.map((group) =>
      limit(async () => {
        const memberEmails = await readGroupMemberEmails(ctx, group);
        await ctx.directoryGroups.replaceMembers({ group, memberEmails });
      }),
    ),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}
