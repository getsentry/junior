import type { ComponentType, SVGProps } from "react";
import type {
  SpaceRefReport,
  SpaceVisibilityReport,
} from "@sentry/junior/api/schema";

import type { ReplyFocusState } from "../threads/threadRoutes";
import { quickOpenMatch } from "./quickOpenMatch";

export type PaletteItem = {
  group: string;
  id: string;
  label: string;
  matches?: number[];
  meta?: string;
  score: number;
  state?: ReplyFocusState;
} & (
  | { icon: ComponentType<SVGProps<SVGSVGElement>>; space?: undefined }
  | {
      icon?: undefined;
      space: SpaceRefReport & { visibility?: SpaceVisibilityReport };
    }
) &
  ({ run(): void; to?: undefined } | { run?: undefined; to: string });

const TEXT_MATCH_SCORE = 1;

type UnscoredItem<T> = T extends unknown ? Omit<T, "matches" | "score"> : never;

export function matchedItem(
  item: UnscoredItem<PaletteItem>,
  query: string | undefined,
  text: readonly (string | null | undefined)[] = [],
): PaletteItem | undefined {
  if (!query) return { ...item, score: 0 };
  const match = quickOpenMatch(item.label, query);
  if (match) return { ...item, matches: match.indices, score: match.score };
  const needle = query.toLowerCase();
  return text.some((value) => value?.toLowerCase().includes(needle))
    ? { ...item, score: TEXT_MATCH_SCORE }
    : undefined;
}
