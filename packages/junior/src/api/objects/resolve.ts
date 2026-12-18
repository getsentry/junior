import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/fan-out";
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
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { webActorFromUser } from "@/threads/web-input";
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
  canViewThreadLink,
  prefetchThreadLinks,
  resolveThreadLink,
} from "./thread";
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

export const OBJECT_LINK_TTL_MS = 60_000;

const DEFAULT_HTTP_CACHE = { staleIfError: true, ttlMs: OBJECT_LINK_TTL_MS };

const CARD_READ_DEADLINE_MS = 10_000;

function cardReadFetch(read: AbortSignal | undefined): typeof fetch {
  return async (input, init) => {
    const deadline = new AbortController();
    const timer = setTimeout(
      () => deadline.abort(new Error("The card read ran out of time")),
      CARD_READ_DEADLINE_MS,
    );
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

const noProviderCall = () =>
  Promise.reject(new Error("A cache-only card read called a provider"));
const NO_PROVIDER_EGRESS: PluginEgress = { fetch: noProviderCall };
const NO_PROVIDER_MCP: PluginViewerMcp = { callTool: noProviderCall };

function coreLinkTypes(app: Pick<AppContext, "config">): ObjectLinkType[] {
  const slack: ObjectLinkType = {
    cacheCards: true,
    canView: async () => true,
    filters: [SLACK_MESSAGE_LINK_FILTER],
    objectTypes: ["message"],
    owner: "junior",
    resolve: (app, viewer, url) => resolveSlackMessageLink(app, viewer, url),
  };
  const automations = getDashboardLinkFilter(app, "/automations/*");
  const threads = getDashboardLinkFilter(app, "/conversations/*");
  const people = getDashboardLinkFilter(app, "/people/*");
  const webPages = webPageLinkType();
  if (!automations || !threads || !people) return [slack, webPages];
  return [
    slack,
    webPages,
    {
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
        canViewThreadLink(app, app.sql.db(), viewer, url),
      filters: [threads],
      objectTypes: ["conversation"],
      owner: "junior",
      prefetch: (app, viewer, urls) =>
        prefetchThreadLinks(app, app.sql.db(), viewer, urls),
      resolve: (app, viewer, url) =>
        resolveThreadLink(app, app.sql.db(), viewer, url),
    },
    {
      cacheOnlyReads: true,
      canView: async () => true,
      filters: [people, { scheme: "mailto" }],
      objectTypes: ["person"],
      owner: "junior",
      resolve: (app, _viewer, url) => resolvePersonLink(app, app.sql.db(), url),
    },
  ];
}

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
      pluginAuth: { async handleAuthRequired() {} },
    }),
    imagePath: (ref, version) =>
      imagePath(app, { ref, source: name }, 640, version),
    findPerson: (account) => resolvePersonByAccount(app, app.sql.db(), account),
    log: createPluginLogger(name),
    plugin: { name },
    viewer,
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
  const card = typeof prefetched === "object" ? prefetched : undefined;
  const outcome = typeof prefetched === "string" ? prefetched : undefined;
  if (
    !(
      card?.canView ?? (await linkType.canView(app, viewer, url, outcome, read))
    )
  ) {
    return linkType.webPageFallback && !read.cacheOnly
      ? await resolveWithLinkType(app, webPageLinkType(), viewer, url)
      : null;
  }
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
  const state = app.state;
  const batched = read.cacheOnly ? createBatchedReads(state) : undefined;
  const pageRead = batched ? { ...read, reads: batched } : read;
  const cardKey = (url: string) =>
    `${viewer.id}:${createHash("sha256").update(url).digest("hex")}`;
  const keptCards = createCache(
    state,
    "object-links",
    batched ? { reads: batched } : undefined,
  );
  const cardLinks = links.filter(({ linkType }) => linkType.cacheCards);
  const prefetchMissedCards = async () => {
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
  const prefetched = new Map([...prefetchedLinks, ...prefetchedCards]);
  const results = await mapBounded(links, async ({ linkType, parsed, url }) => {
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
        staleIfError: true,
        value: await resolve(),
        ttlMs: OBJECT_LINK_TTL_MS,
      }));
      if (!object) return [];
      const age = object.fetchedAt ?? fetchedAt;
      return [{ object: age ? { ...object, fetchedAt: age } : object, url }];
    } catch (error) {
      logException(error, "object_link.resolve.failed", {
        "app.plugin.name": linkType.owner,
      });
      return [];
    }
  });
  return results.flat();
}
