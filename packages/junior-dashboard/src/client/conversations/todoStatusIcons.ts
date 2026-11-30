import type { ConversationTodo } from "@sentry/junior/api/schema";
import { Circle, CircleDashed, CircleX } from "lucide-react";
import type { ComponentType, SVGProps } from "react";

import { DoneCheck } from "./DoneCheck";

/** The icon of each To-do status, wherever a To-do shows. */
export const todoStatusIcons: Record<
  ConversationTodo["status"],
  ComponentType<SVGProps<SVGSVGElement>>
> = {
  open: Circle,
  in_progress: CircleDashed,
  done: DoneCheck,
  dropped: CircleX,
};
