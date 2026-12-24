import type { BaseContext } from "@/base-context";
import type { ObjectLinkType } from "@/chat/object-cards/link-types";

export interface ObjectCardsContext {
  threadLinkTypes(app: Pick<BaseContext, "config">): ObjectLinkType[];
}
