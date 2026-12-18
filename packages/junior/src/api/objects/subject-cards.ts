import type { AppContext } from "@/app/context-types";
import type { ObjectLinkApp } from "@/api/objects/link-types";
import type {
  ObjectType,
  OwnedObjectAnnotation,
  User,
} from "@sentry/junior-plugin-api";
import { readSubjectLinks, subjectKey } from "@/inbox/subject-links";
import type { InboxItemSubject } from "@/inbox/subjects";
import {
  findObjectLinkType,
  type ObjectLinkRead,
  type ObjectLinkType,
} from "./link-types";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { readObjectLinkTypes, resolveObjectLinks } from "./resolve";

export interface ObjectCardSource {
  owner?: { objectType: ObjectType; plugin: string } | undefined;
  subject?: InboxItemSubject | undefined;
  url?: string | null | undefined;
}

export interface ObjectCardView {
  label?: string;
  object?: OwnedObjectAnnotation;
  url: string;
}

export function ownerLinkLabel(
  app: Pick<AppContext, "config" | "plugins">,
  plugin: string,
  url: string | null | undefined,
  linkTypes: readonly ObjectLinkType[] = readObjectLinkTypes(app, app.plugins),
): string | undefined {
  const parsed = url ? URL.parse(url) : null;
  if (!parsed) return undefined;
  const linkType = findObjectLinkType(linkTypes, parsed);
  return (
    (linkType?.owner === plugin ? linkType.label?.(parsed) : undefined) ??
    parsed.host
  );
}

export async function resolveObjectCards(
  app: ObjectLinkApp,
  viewer: User | undefined,
  sources: readonly ObjectCardSource[],
  mode: Pick<ObjectLinkRead, "cacheOnly"> = {},
): Promise<Array<ObjectCardView | undefined>> {
  const subjects = sources.flatMap(({ subject }) =>
    subject ? [{ subject }] : [],
  );
  const links =
    subjects.length > 0
      ? await readSubjectLinks(app, app.sql.db(), subjects)
      : new Map<string, string>();
  const linkTypes = readObjectLinkTypes(app, app.plugins);
  const labels: Array<string | undefined> = [];
  const urls = sources.map((source, index) => {
    const url =
      (source.subject && links.get(subjectKey(source.subject))) ??
      source.url ??
      undefined;
    if (!url || !source.owner) return url;
    const { objectType, plugin } = source.owner;
    const parsed = URL.parse(url);
    const linkType = parsed && findObjectLinkType(linkTypes, parsed);
    if (
      !parsed ||
      linkType?.owner !== plugin ||
      !linkType.objectTypes.includes(objectType)
    ) {
      return undefined;
    }
    labels[index] = ownerLinkLabel(app, plugin, url, [linkType]);
    return url;
  });
  const read = [...new Set(urls.filter((url) => url !== undefined))];
  const cards = new Map(
    viewer && read.length > 0
      ? (await resolveObjectLinks(app, viewer, read, mode)).map(
          ({ object, url }) => [url, object],
        )
      : [],
  );
  return urls.map((url, index) => {
    if (!url) return undefined;
    const object = cards.get(url);
    const owner = sources[index]?.owner;
    const label = labels[index];
    return {
      ...(label ? { label } : undefined),
      ...(object && (!owner || object.plugin === owner.plugin)
        ? { object }
        : undefined),
      url,
    };
  });
}
