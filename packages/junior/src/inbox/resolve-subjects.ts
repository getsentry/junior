import type { ObjectLinkApp } from "@/chat/object-cards/link-types";
import type { User } from "@sentry/junior-plugin-api";
import type { ObjectLinkRead } from "@/chat/object-cards/link-types";
import {
  resolveObjectCards,
  type ObjectCardView,
} from "@/chat/object-cards/subject-cards";
import { subjectKey } from "@/chat/plugins/subject-links";
import type { InboxItem } from "@/inbox-items/store";

export type InboxSubjectView = ObjectCardView;

export async function resolveInboxItemSubjects(
  app: ObjectLinkApp,
  viewer: User,
  items: readonly Pick<InboxItem, "subject">[],
  mode: Pick<ObjectLinkRead, "cacheOnly"> = {},
): Promise<Map<string, InboxSubjectView>> {
  const views = await resolveObjectCards(
    app,
    viewer,
    items.map(({ subject }) => ({ subject })),
    mode,
  );
  return new Map(
    items.flatMap((item, index) => {
      const view = views[index];
      return view ? [[subjectKey(item.subject), view] as const] : [];
    }),
  );
}
