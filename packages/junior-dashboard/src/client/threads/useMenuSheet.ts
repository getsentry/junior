import { useEffect, useRef, useState } from "react";

export function useMenuSheet() {
  const [open, setOpen] = useState(false);
  const chosen = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (open) return;
    const action = chosen.current;
    chosen.current = undefined;
    if (action) setTimeout(action);
  }, [open]);
  return {
    close(action?: () => void) {
      chosen.current = action;
      setOpen(false);
    },
    open,
    show: () => setOpen(true),
  };
}
