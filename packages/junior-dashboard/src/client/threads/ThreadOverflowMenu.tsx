import { Ellipsis } from "lucide-react";
import { useState, type ReactNode, type RefObject } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { HeaderIconButton } from "./ThreadHeaderActions";

export const THREAD_MENU_BUTTON_CLASS =
  "border border-dashboard-border-strong text-dashboard-text hover:border-dashboard-border-heavy";

export function ThreadOverflowMenu(props: {
  buttonRef?: RefObject<HTMLButtonElement | null>;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <DropdownMenu modal={false} onOpenChange={setOpen} open={open}>
      <DropdownMenuTrigger
        ref={props.buttonRef}
        render={
          <HeaderIconButton
            className={THREAD_MENU_BUTTON_CLASS}
            label={open ? "Close thread menu" : "Thread menu"}
            tooltipDisabled={open}
          >
            <Ellipsis aria-hidden="true" size={18} strokeWidth={2} />
          </HeaderIconButton>
        }
      />
      <DropdownMenuContent align="end" className="w-56">
        {props.children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
