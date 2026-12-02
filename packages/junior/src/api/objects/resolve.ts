import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/chat/fan-out";
import { createHash } from "node:crypto";
import {
  CACHE_LOAD_TIMEOUT_MS,
  type CacheEntry,
  untilAborted,
  objectAnnotationSchema,
  ownedObjectAnnotationSchema,
  type ObjectLinkContext,
  type ObjectLinkPrefetchOutcome,
  type ObjectType,
  type OwnedObjectAnnotation,
  type PluginCache,
  type PluginEgress,
  type PluginObjectLinkDefinition,
  type PluginRegistration,
  type PluginViewerMcp,
  type User,
} from "@sentry/junior-plugin-api";
import { getDashboardLinkFilter } from "@/chat/dashboard-link";
import { credentialContextForActor } from "@/chat/credentials/context";
import { webActorFromUser } from "@/chat/conversations/web-input";
import { createPluginEgress } from "@/chat/egress/plugin";
import { imagePath } from "@/chat/images/ids";
import { logException } from "@/chat/logging";
import { createViewerMcp } from "@/chat/mcp/viewer";
import { replaceAnnotationSubjectId } from "@/chat/plugins/annotations";
import { createPluginCache } from "@/chat/plugins/cache";
import { createPluginLogger } from "@/chat/plugins/logging";
import { createBatchedReads } from "@/chat/state/batched-reads";
import { createCache } from "@/chat/state/cache";
import { canViewAutomationLink, resolveAutomationLink } from "./automation";
import {
  canViewConversationLink,
  prefetchConversationLinks,
  resolveConversationLink,
} from "./conversation";
import {
  assertNoObjectLinkConflicts,
  findObjectLinkType,
  linkTypeName,
  type ObjectLinkPrefetched,
  type ObjectLinkApp,
  type ObjectLinkRead,
  type ObjectLinkType,
} from "./link-types";
import { resolvePersonByAccount, resolvePersonLink } from "./person";
import {
  resolveSlackMessageLink,
  SLACK_MESSAGE_LINK_FILTER,
} from "./slack-message";
import { webPageLinkType } from "./web-page/resolve";

/** A card is a short-lived read. A changed object shows within this time. */
export const OBJECT_LINK_TTL_MS = 60_000;

// A link type without its own `httpCache` keeps each response this long,
// and shows the last one when a read fails.
const DEFAULT_HTTP_CACHE = { staleIfError: true, ttlMs: OBJECT_LINK_TTL_MS };

// Links resolve outside a Turn, so no person is the credential subject. This
// system Actor gets only credentials that a plugin owns, never the viewer's.
// Each plugin checks that the viewer may see an object before it returns it.
// A card is not worth a longer wait, so a card read's provider call ends
// after this, body included. Egress also has its own, longer deadline.
const CARD_READ_DEADLINE_MS = 10_000;

function cardReadFetch(read: AbortSignal | undefined): typeof fetch {
  return async (input, init) => {
    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(new Error("The card read ran out of time")),
      CARD_READ_DEADLINE_MS,
    );
    // A finished read must not keep the process alive until the deadline.
    timer.unref?.();
    return await fetch(input, {
      ...init,
      signal: AbortSignal.any([
        ...(init?.signal ? [init.signal] : []),
        ...(read ? [read] : []),
        deadline.signal,
      ]),
    });
  };
}

/**
 * Run one card read, its access check included, within the cache load
 * timeout. The read loads cache entries that other card reads wait for, so
 * it ends before they give up on it, also when a step ignores the signal.
 */
async function withCardReadDeadline<T>(
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const deadline = new AbortController();
  const timer = setTimeout(
    () => deadline.abort(new Error("The card read ran out of time")),
    CACHE_LOAD_TIMEOUT_MS,
  );
  timer.unref?.();
  try {
    return await untilAborted(run(deadline.signal), deadline.signal);
  } finally {
    clearTimeout(timer);
  }
}

const OBJECT_LINK_SYSTEM_ACTOR = {
  platform: "system",
  name: "object-link",
} as const;

// A cache-only read must not reach a provider, so a plugin that tries fails.
const noProviderCall = () =>
  Promise.reject(new Error("A cache-only card read called a provider"));
const NO_PROVIDER_EGRESS: PluginEgress = { fetch: noProviderCall };
const NO_PROVIDER_MCP: PluginViewerMcp = { callTool: noProviderCall };

function coreLinkTypes(app: Pick<AppContext, "config">): ObjectLinkType[] {
  // Slack runtime is in core until Slack is a plugin.
  const slack: ObjectLinkType = {
    // Slack reads do not go through plugin egress.
    cacheCards: true,
    // The card read checks channel access inside the viewer's Slack
    // workspace, so it shares one Slack installation with the check.
    canView: async () => true,
    filters: [SLACK_MESSAGE_LINK_FILTER],
    objectTypes: ["message"],
    owner: "junior",
    resolve: (app, viewer, url) => resolveSlackMessageLink(app, viewer, url),
  };
  const automations = getDashboardLinkFilter(app, "/automations/*");
  const conversations = getDashboardLinkFilter(app, "/conversations/*");
  const people = getDashboardLinkFilter(app, "/people/*");
  // Any other public page. Its filters are the least specific.
  const webPages = webPageLinkType();
  // These links need the dashboard: each card links to a dashboard page.
  if (!automations || !conversations || !people) return [slack, webPages];
  return [
    slack,
    webPages,
    {
      // The card reads the Automation from the database, so a change, such
      // as a pause, shows at once.
      canView: (app, viewer, url) => canViewAutomationLink(app, viewer, url),
      filters: [automations],
      cacheOnlyReads: true,
      label: () => "Automation",
      objectTypes: ["automation"],
      owner: "junior",
      resolve: (app, viewer, url) => resolveAutomationLink(app, viewer, url),
    },
    {
      cacheCards: true,
      cacheOnlyReads: true,
      canView: (app, viewer, url) =>
        canViewConversationLink(app, app.sql.db(), viewer, url),
      filters: [conversations],
      objectTypes: ["conversation"],
      owner: "junior",
      prefetch: (app, viewer, urls) =>
        prefetchConversationLinks(app, app.sql.db(), viewer, urls),
      resolve: (app, viewer, url) =>
        resolveConversationLink(app, app.sql.db(), viewer, url),
    },
    {
      // Person cards read the identity cache. A link or unlink clears it.
      cacheOnlyReads: true,
      // Every signed-in viewer sees the People pages.
      canView: async () => true,
      filters: [people, { scheme: "mailto" }],
      objectTypes: ["person"],
      owner: "junior",
      resolve: (app, _viewer, url) => resolvePersonLink(app, app.sql.db(), url),
    },
  ];
}

/**
 * Keep a plugin's cache from saving anything after one of its HTTP reads
 * served a stale body. A saved copy would look fresh, so later cards would
 * hide their age.
 */
function cardReadCache(
  cache: PluginCache,
  servedStale: () => boolean,
): PluginCache {
  return {
    get: async (key, options) => await cache.get(key, options),
    getMany: async (keys, options) => await cache.getMany(keys, options),
    async getOrLoad<T>(
      key: string,
      load: () => Promise<CacheEntry<T>>,
      options?: { refresh?: boolean },
    ): Promise<T> {
      return await cache.getOrLoad(
        key,
        async () => {
          const entry = await load();
          return servedStale() ? { value: entry.value } : entry;
        },
        options,
      );
    },
    async update<T>(
      key: string,
      next: (current: T | undefined) => CacheEntry<T> | undefined,
    ): Promise<void> {
      await cache.update<T>(key, (current) =>
        servedStale() ? undefined : next(current),
      );
    },
    delete: async (key) => await cache.delete(key),
  };
}

function objectLinkContext(
  app: ObjectLinkApp,
  name: string,
  link: PluginObjectLinkDefinition,
  viewer: User,
  prefetched?: ObjectLinkPrefetchOutcome,
  read: ObjectLinkRead = {},
): ObjectLinkContext {
  const cached = link.httpCache
    ? { staleIfError: link.httpCache.staleIfError ?? true, ...link.httpCache }
    : DEFAULT_HTTP_CACHE;
  let servedStale = false;
  const onStale = (storedAtMs: number) => {
    servedStale = true;
    read.onStale?.(storedAtMs);
  };
  // A read that must count a change of access at once asks the provider
  // each time. A 304 still proves that the credential may read it.
  const httpCache = {
    ...(read.now ? { staleIfError: false, ttlMs: 0 } : cached),
    onStale,
  };
  return {
    ...(prefetched ? { prefetchOutcome: prefetched } : undefined),
    cache: cardReadCache(
      createPluginCache(app, name, read.onStale, read.reads),
      () => servedStale,
    ),
    db: app.sql.db(),
    egress: createPluginEgress(app, {
      credentialContext: credentialContextForActor(OBJECT_LINK_SYSTEM_ACTOR),
      fetch: cardReadFetch(read.signal),
      httpCache,
      // A card is optional. It must never ask anyone to authorize.
      pluginAuth: { async handleAuthRequired() {} },
    }),
    // The width of web page thumbnails, so every card looks the same.
    imagePath: (ref, version) =>
      imagePath(app, { ref, source: name }, 640, version),
    findPerson: (account) => resolvePersonByAccount(app, app.sql.db(), account),
    log: createPluginLogger(name),
    plugin: { name },
    viewer,
    // The viewer's User id is the subject of their dashboard connections.
    // Only that subject's own OAuth token is used.
    viewerEgress: createPluginEgress(app, {
      credentialContext: credentialContextForActor(webActorFromUser(viewer)),
      fetch: cardReadFetch(read.signal),
      httpCache,
      pluginAuth: { async handleAuthRequired() {} },
      userOAuthOnly: true,
    }),
    viewerMcp: createViewerMcp(app, name, viewer.id, read.signal),
    replaceSubjectId: (subject) =>
      replaceAnnotationSubjectId(app.sql.db(), { ...subject, plugin: name }),
    ...(read.cacheOnly
      ? {
          cacheOnly: true,
          egress: NO_PROVIDER_EGRESS,
          viewerEgress: NO_PROVIDER_EGRESS,
          viewerMcp: NO_PROVIDER_MCP,
        }
      : undefined),
  };
}

function pluginLinkTypes(plugin: PluginRegistration): ObjectLinkType[] {
  const name = plugin.manifest.name;
  return (plugin.objectLinks ?? []).map((link) => ({
    ...(link.cacheCards ? { cacheCards: true } : undefined),
    ...(link.cacheOnlyReads ? { cacheOnlyReads: true } : undefined),
    canView: (app, viewer, url, prefetched, read) =>
      link.canView(
        objectLinkContext(app, name, link, viewer, prefetched, read),
        url,
      ),
    filters: link.filters,
    ...(link.label ? { label: link.label } : undefined),
    objectTypes: link.objectTypes,
    owner: name,
    ...(link.prefetch
      ? {
          prefetch: async (
            app: ObjectLinkApp,
            viewer: User,
            urls: URL[],
            read?: ObjectLinkRead,
          ) =>
            await link.prefetch?.(
              objectLinkContext(app, name, link, viewer, undefined, read),
              urls,
            ),
        }
      : undefined),
    resolve: (app, viewer, url, prefetched, read) =>
      link.resolve(
        objectLinkContext(app, name, link, viewer, prefetched, read),
        url,
      ),
    ...(link.webPageFallback ? { webPageFallback: true } : undefined),
  }));
}

/**
 * Return the link types of core and the plugins. Throws when two of them
 * claim the same URLs, so app setup fails at load time.
 */
export function readObjectLinkTypes(
  app: Pick<AppContext, "config">,
  plugins: readonly PluginRegistration[],
): ObjectLinkType[] {
  const linkTypes = [
    ...coreLinkTypes(app),
    ...plugins.flatMap(pluginLinkTypes),
  ];
  assertNoObjectLinkConflicts(linkTypes);
  return linkTypes;
}

/**
 * Return the object type of the link type that claims a URL, such as
 * `code_change` for a pull request link from the GitHub plugin. The plugin
 * that owns the link type decides; core only reads its filters. A link type
 * that can open more than one type, such as a GitHub issue URL that can open
 * a pull request, names no type from the URL alone.
 */
export function readLinkObjectType(
  app: Pick<AppContext, "config" | "plugins">,
  url: string,
  linkTypes: readonly ObjectLinkType[] = readObjectLinkTypes(app, app.plugins),
): ObjectType | undefined {
  if (!URL.canParse(url)) return undefined;
  const objectTypes = findObjectLinkType(linkTypes, new URL(url))?.objectTypes;
  return objectTypes?.length === 1 ? objectTypes[0] : undefined;
}

type ResolvedObjectLink = {
  linkType: ObjectLinkType;
  object: OwnedObjectAnnotation;
};

async function resolveWithLinkType(
  app: ObjectLinkApp,
  linkType: ObjectLinkType,
  viewer: User,
  url: URL,
  prefetched?: ObjectLinkPrefetched,
  read: Pick<ObjectLinkRead, "cacheOnly" | "now" | "reads" | "signal"> = {},
): Promise<ResolvedObjectLink | null> {
  // A prefetch that read the card leaves the URL nothing to read.
  const card = typeof prefetched === "object" ? prefetched : undefined;
  const outcome = typeof prefetched === "string" ? prefetched : undefined;
  if (
    !(
      card?.canView ?? (await linkType.canView(app, viewer, url, outcome, read))
    )
  ) {
    // The web page card reads only what anyone can read signed out. A
    // cache-only read shows only the stored title and link instead.
    return linkType.webPageFallback && !read.cacheOnly
      ? await resolveWithLinkType(app, webPageLinkType(), viewer, url)
      : null;
  }
  // The card is as old as the oldest entry that served after its TTL.
  let fetchedAtMs: number | undefined;
  const resolved = card
    ? card.object
    : await linkType.resolve(app, viewer, url, outcome, {
        ...read,
        onStale: (storedAtMs) => {
          fetchedAtMs = Math.min(fetchedAtMs ?? storedAtMs, storedAtMs);
        },
      });
  if (!resolved) return null;
  const object = objectAnnotationSchema.parse(resolved);
  if (!linkType.objectTypes.includes(object.objectType)) {
    throw new Error(
      `Link type "${linkTypeName(linkType)}" returned a ${object.objectType} object.`,
    );
  }
  return {
    linkType,
    object: ownedObjectAnnotationSchema.parse({
      ...object,
      ...(fetchedAtMs === undefined
        ? undefined
        : { fetchedAt: new Date(fetchedAtMs).toISOString() }),
      plugin: linkType.owner,
    }),
  };
}

/**
 * Return whether a link type of `plugin` claims the URL, lets the viewer
 * see it now, and reads an object there. A missing or deleted object does
 * not count. Neither does the web page card: it shows what anyone can read
 * signed out, not what the viewer can see.
 */
export async function viewerCanViewPluginLink(
  app: ObjectLinkApp,
  viewer: User,
  url: URL,
  plugin: string,
): Promise<boolean> {
  const linkType = findObjectLinkType(
    readObjectLinkTypes(app, app.plugins),
    url,
  );
  if (linkType?.owner !== plugin) return false;
  return await withCardReadDeadline(async (signal) => {
    const read = { now: true, signal } as const;
    return (
      (await linkType.canView(app, viewer, url, undefined, read)) &&
      Boolean(await linkType.resolve(app, viewer, url, undefined, read))
    );
  });
}

// Each link type loads its URLs in one call, so a page of cards does not
// read the provider once per card. A cache-only prefetch reads the cache
// entries of every card at once instead. A failed prefetch only costs the
// per-card reads. Returns the outcome of each URL that its link type
// reported, for that URL's own resolve.
async function prefetchLinks(
  app: ObjectLinkApp,
  viewer: User,
  links: ReadonlyArray<{ linkType: ObjectLinkType; parsed: URL }>,
  read: Pick<ObjectLinkRead, "cacheOnly" | "reads">,
): Promise<Map<ObjectLinkType, ReadonlyMap<string, ObjectLinkPrefetched>>> {
  const byType = new Map<ObjectLinkType, URL[]>();
  for (const { linkType, parsed } of links) {
    if (linkType.prefetch && (!read.cacheOnly || linkType.cacheOnlyReads))
      byType.set(linkType, [...(byType.get(linkType) ?? []), parsed]);
  }
  const outcomes = new Map<
    ObjectLinkType,
    ReadonlyMap<string, ObjectLinkPrefetched>
  >();
  await mapBounded(byType, async ([linkType, typeUrls]) => {
    try {
      const typeOutcomes = await linkType.prefetch?.(
        app,
        viewer,
        typeUrls,
        read,
      );
      if (typeOutcomes) outcomes.set(linkType, typeOutcomes);
    } catch (error) {
      logException(error, "object_link.prefetch.failed", {
        "app.plugin.name": linkType.owner,
      });
    }
  });
  return outcomes;
}

/**
 * Resolve links to object cards for one viewer. A link without a link type,
 * without access, or with a failed read gets no card. Nothing is saved on a
 * Conversation. `cacheOnly` reads, for a page load or a poll, make
 * no provider call: they show only what the caches hold.
 */
export async function resolveObjectLinks(
  app: ObjectLinkApp,
  viewer: User,
  urls: readonly string[],
  read: Pick<ObjectLinkRead, "cacheOnly"> = {},
): Promise<Array<{ object: OwnedObjectAnnotation; url: string }>> {
  const linkTypes = readObjectLinkTypes(app, app.plugins);
  const links = [...new Set(urls)].flatMap((url) => {
    const parsed = URL.canParse(url) ? new URL(url) : undefined;
    const linkType = parsed && findObjectLinkType(linkTypes, parsed);
    return parsed && linkType ? [{ linkType, parsed, url }] : [];
  });
  // A page read makes many cards. Each link type, and the kept cards, read
  // the cache entries of every card in one round trip first, and the card
  // reads use that copy, so the reads of a page do not grow with its cards.
  const state = app.state;
  const batched = read.cacheOnly ? createBatchedReads(state) : undefined;
  const pageRead = batched ? { ...read, reads: batched } : read;
  // Each viewer has their own entry: a card holds only what they see.
  const cardKey = (url: string) =>
    `${viewer.id}:${createHash("sha256").update(url).digest("hex")}`;
  const keptCards = createCache(
    state,
    "object-links",
    batched ? { reads: batched } : undefined,
  );
  const cardLinks = links.filter(({ linkType }) => linkType.cacheCards);
  // Read every kept card of the page at once, then prefetch only the links
  // with none. A failed read only costs the per-card reads.
  const prefetchMissedCards = async () => {
    if (!batched) return undefined;
    const kept = await keptCards
      .getMany(cardLinks.map(({ url }) => cardKey(url)))
      .catch((error: unknown) => {
        logException(error, "object_link.kept_cards.failed");
      });
    return await prefetchLinks(
      app,
      viewer,
      cardLinks.filter((_, index) => kept?.[index] === undefined),
      pageRead,
    );
  };
  const [prefetchedLinks, prefetchedCards] = await Promise.all([
    prefetchLinks(
      app,
      viewer,
      links.filter(({ linkType }) => !linkType.cacheCards),
      pageRead,
    ),
    prefetchMissedCards(),
  ]);
  const prefetched = new Map([...prefetchedLinks, ...(prefetchedCards ?? [])]);
  const results = await mapBounded(links, async ({ linkType, parsed, url }) => {
    // A link type that cannot read only its cache shows only a kept card.
    const reads = !read.cacheOnly || linkType.cacheOnlyReads;
    const key = cardKey(url);
    const resolve = async () =>
      (
        await withCardReadDeadline((signal) =>
          resolveWithLinkType(
            app,
            linkType,
            viewer,
            parsed,
            prefetched.get(linkType)?.get(parsed.href),
            { ...pageRead, signal },
          ),
        )
      )?.object ?? null;
    try {
      if (!reads) {
        // Only a fresh card, which a live read kept after its access check.
        const kept = linkType.cacheCards
          ? await keptCards.get<ResolvedObjectLink["object"] | null>(key)
          : undefined;
        return kept ? [{ object: kept, url }] : [];
      }
      if (!linkType.cacheCards) {
        const object = await resolve();
        return object ? [{ object, url }] : [];
      }
      let fetchedAt: string | undefined;
      const cache = createCache(state, "object-links", {
        onStale: (storedAtMs) => {
          fetchedAt = new Date(storedAtMs).toISOString();
        },
        ...(batched ? { reads: batched } : undefined),
      });
      const object = await cache.getOrLoad(key, async () => ({
        // A failed read shows the last good card.
        staleIfError: true,
        value: await resolve(),
        ttlMs: OBJECT_LINK_TTL_MS,
      }));
      if (!object) return [];
      // A stale read inside the card is older than the card's entry.
      const age = object.fetchedAt ?? fetchedAt;
      return [{ object: age ? { ...object, fetchedAt: age } : object, url }];
    } catch (error) {
      // One failed provider read must not hide the other cards.
      logException(error, "object_link.resolve.failed", {
        "app.plugin.name": linkType.owner,
      });
      return [];
    }
  });
  return results.flat();
}
