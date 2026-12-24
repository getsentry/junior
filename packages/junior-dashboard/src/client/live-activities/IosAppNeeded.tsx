import { Info } from "lucide-react";

import { getDashboardAgentName } from "../agentName";
import { Button } from "../components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "../components/ui/popover";

export function IosAppNeeded() {
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            aria-label="Why is this off?"
            className="size-6 rounded-md"
            size="icon"
            variant="ghost"
          >
            <Info aria-hidden className="size-3.5" />
          </Button>
        }
      />
      <PopoverContent align="start" side="top">
        Open the {getDashboardAgentName()} iOS app and sign in first. Live
        Activities show on the iPhones and iPads where you use it.
      </PopoverContent>
    </Popover>
  );
}
