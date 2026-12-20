import { useEffect, type CSSProperties } from "react";
import { useKeyboardBand } from "@dashboard/keyboardBand";

export function PhoneSheetBand(props: {
  onChange(style: CSSProperties | undefined): void;
}) {
  const band = useKeyboardBand();
  const { onChange } = props;
  useEffect(() => {
    if (!band) {
      onChange(undefined);
      return;
    }
    const vars: CSSProperties & Record<`--phone-sheet-${string}`, string> = {
      "--phone-sheet-bottom": "auto",
      "--phone-sheet-pb": "0.75rem",
      "--phone-sheet-height": `${band.heightPx}px`,
      "--phone-sheet-top": `${band.offsetTopPx}px`,
    };
    onChange(vars);
  }, [band, onChange]);
  return null;
}
