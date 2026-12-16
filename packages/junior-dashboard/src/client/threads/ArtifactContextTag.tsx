import { Check, Layers, Minus } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "../components/ui/badge";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "../components/ui/popover";

const SEES = [
  "Core safety, context-trust, and tool rules",
  "The artifacts repo's AGENTS.md and artifact-design skill, loaded before the first step",
  "The repo's design skills",
  "The brief from the Thread that asked",
  "Read-only research tools, such as GitHub and Sentry",
];

const LEFT_OUT = [
  "Persona and company context",
  "Junior's skill catalog",
  "Memories and related conversations",
  "The asking Thread's history and Sandbox",
];

export function ArtifactContextTag() {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Badge
            className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 font-medium"
            render={<button type="button" />}
            variant="outline"
          />
        }
      >
        <Layers aria-hidden="true" className="size-3 shrink-0" />
        Clean context
      </PopoverTrigger>
      <PopoverContent align="start" className="flex flex-col gap-3">
        <PopoverTitle className="text-sm font-semibold text-dashboard-text">
          What this artifact Thread sees
        </PopoverTitle>
        <ContextList
          icon={<Check className="size-3.5 text-emerald-400" />}
          items={SEES}
          title="Included"
        />
        <ContextList
          icon={<Minus className="size-3.5 text-dashboard-text-faint" />}
          items={LEFT_OUT}
          title="Left out"
        />
      </PopoverContent>
    </Popover>
  );
}

function ContextList(props: {
  icon: ReactNode;
  items: string[];
  title: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-dashboard-text-muted">
        {props.title}
      </span>
      <ul className="m-0 flex list-none flex-col gap-1 p-0">
        {props.items.map((item) => (
          <li className="flex items-start gap-2 leading-snug" key={item}>
            <span aria-hidden="true" className="mt-0.5 flex-none">
              {props.icon}
            </span>
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}
