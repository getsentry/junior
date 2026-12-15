import type { ThreadTodo } from "@sentry/junior/api/schema";
import { Circle, CircleDashed, CircleX } from "lucide-react";
import type { ComponentType, SVGProps } from "react";

import { DoneCheck } from "./DoneCheck";

export const todoStatusIcons: Record<
  ThreadTodo["status"],
  ComponentType<SVGProps<SVGSVGElement>>
> = {
  open: Circle,
  in_progress: CircleDashed,
  done: DoneCheck,
  dropped: CircleX,
};
