import {
  objectLinkFilterMatches,
  objectLinkFilterSpecificity,
  type ObjectAnnotation,
  type ObjectLinkFilter,
  type ObjectLinkPrefetchOutcome,
  type ObjectType,
  type User,
} from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { BatchedReads } from "@/chat/state/batched-reads";

export type ObjectLinkApp = Pick<BaseContext, "config" | "sql" | "state"> &
  ObjectCardsContext &
  PluginsContext;

export type LinkTypesApp = Pick<
  ObjectLinkApp,
  "config" | "coreRegistrations" | "plugins" | "threadLinkTypes"
>;

export interface ObjectLinkRead {
  cacheOnly?: true;
  now?: true;
  onStale?(storedAtMs: number): void;
  reads?: BatchedReads;
  signal?: AbortSignal;
}

export interface PrefetchedObjectCard {
  canView: boolean;
  object?: ObjectAnnotation;
}

export type ObjectLinkPrefetched =
  | ObjectLinkPrefetchOutcome
  | PrefetchedObjectCard;

export interface ObjectLinkType {
  cacheCards?: true;
  cacheOnlyReads?: true;
  canView(
    app: ObjectLinkApp,
    viewer: User,
    url: URL,
    prefetched?: ObjectLinkPrefetchOutcome,
    read?: ObjectLinkRead,
  ): Promise<boolean>;
  filters: readonly ObjectLinkFilter[];
  label?(url: URL): string | undefined;
  objectTypes: readonly ObjectType[];
  owner: string;
  prefetch?(
    app: ObjectLinkApp,
    viewer: User,
    urls: URL[],
    read?: ObjectLinkRead,
  ): Promise<ReadonlyMap<string, ObjectLinkPrefetched> | void>;
  resolve(
    app: ObjectLinkApp,
    viewer: User,
    url: URL,
    prefetched?: ObjectLinkPrefetchOutcome,
    read?: ObjectLinkRead,
  ): Promise<ObjectAnnotation | undefined>;
  webPageFallback?: true;
}

export function linkTypeName(linkType: ObjectLinkType): string {
  return `${linkType.owner}/${linkType.objectTypes.join("/")}`;
}

function compareSpecificity(left: number[], right: number[]): number {
  for (let index = 0; index < left.length; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

function filtersOverlap(
  left: ObjectLinkFilter,
  right: ObjectLinkFilter,
): boolean {
  if ((left.scheme ?? "https") !== (right.scheme ?? "https")) return false;
  if (left.host !== right.host) return false;
  if (!pathsOverlap(left, right)) return false;
  if (left.target?.param !== right.target?.param) return true;
  const rightTargets = right.target?.filters ?? [];
  return (
    left.target === undefined ||
    left.target.filters.some((leftTarget) =>
      rightTargets.some((rightTarget) =>
        targetsOverlap(leftTarget, rightTarget),
      ),
    )
  );
}

function targetsOverlap(
  left: ObjectLinkFilter,
  right: ObjectLinkFilter,
): boolean {
  if ((left.scheme ?? "https") !== (right.scheme ?? "https")) return false;
  if (!hostsOverlap(left.host, right.host)) return false;
  if (left.path !== undefined) return pathClaims(right, left.path);
  if (right.path !== undefined) return pathClaims(left, right.path);
  if (left.pathPrefix !== undefined && right.pathPrefix !== undefined) {
    return (
      left.pathPrefix.startsWith(right.pathPrefix) ||
      right.pathPrefix.startsWith(left.pathPrefix)
    );
  }
  return bothPatterns(left, right) ? pathsOverlap(left, right) : true;
}

function hostsOverlap(left?: string, right?: string): boolean {
  if (left === undefined || right === undefined) return true;
  return hostClaims(left, right) || hostClaims(right, left);
}

function hostClaims(wide: string, narrow: string): boolean {
  return (
    wide === narrow || (wide.startsWith("*.") && narrow.endsWith(wide.slice(1)))
  );
}

function pathClaims(filter: ObjectLinkFilter, path: string): boolean {
  const { path: exact, pathPattern, pathPrefix } = filter;
  return objectLinkFilterMatches(
    { path: exact, pathPattern, pathPrefix },
    new URL(path, "https://link.invalid"),
  );
}

function bothPatterns(left: ObjectLinkFilter, right: ObjectLinkFilter) {
  return left.pathPattern !== undefined && right.pathPattern !== undefined;
}

function pathsOverlap(left: ObjectLinkFilter, right: ObjectLinkFilter) {
  if (left.pathPattern !== undefined && right.pathPattern !== undefined) {
    const leftParts = left.pathPattern.split("/");
    const rightParts = right.pathPattern.split("/");
    return (
      leftParts.length === rightParts.length &&
      leftParts.every(
        (part, index) =>
          part === "*" ||
          rightParts[index] === "*" ||
          part === rightParts[index],
      )
    );
  }
  return (
    left.path === right.path &&
    left.pathPrefix === right.pathPrefix &&
    left.pathPattern === right.pathPattern
  );
}

export function assertNoObjectLinkConflicts(
  linkTypes: readonly ObjectLinkType[],
): void {
  const filters = linkTypes.flatMap((linkType) =>
    linkType.filters.map((filter) => ({ filter, linkType })),
  );
  for (const [index, left] of filters.entries()) {
    for (const right of filters.slice(index + 1)) {
      if (
        left.linkType !== right.linkType &&
        compareSpecificity(
          objectLinkFilterSpecificity(left.filter),
          objectLinkFilterSpecificity(right.filter),
        ) === 0 &&
        filtersOverlap(left.filter, right.filter)
      ) {
        throw new Error(
          `Link types "${linkTypeName(left.linkType)}" and "${linkTypeName(right.linkType)}" claim the same URLs with equal filters.`,
        );
      }
    }
  }
}

export function findObjectLinkType<
  T extends { filters: readonly ObjectLinkFilter[] },
>(linkTypes: readonly T[], url: URL): T | undefined {
  let best: { linkType: T; specificity: number[] } | undefined;
  for (const linkType of linkTypes) {
    for (const filter of linkType.filters) {
      if (!objectLinkFilterMatches(filter, url)) continue;
      const specificity = objectLinkFilterSpecificity(filter);
      if (!best || compareSpecificity(specificity, best.specificity) > 0) {
        best = { linkType, specificity };
      }
    }
  }
  return best?.linkType;
}
