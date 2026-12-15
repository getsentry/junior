import { lazy, Suspense, useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { useMobileLayout } from "../layoutMedia";

const LinkedSnoozeDialog = lazy(() =>
  import("./LinkedSnoozeDialog").then((module) => ({
    default: module.LinkedSnoozeDialog,
  })),
);

export function LinkedSnooze() {
  const [params, setParams] = useSearchParams();
  const [itemId, setItemId] = useState<string>();
  const linkedId = params.get("snooze") ? params.get("item") : null;
  const mobile = useMobileLayout();
  useEffect(() => {
    if (!linkedId) return;
    setItemId(linkedId);
    if (mobile) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete("snooze");
        return next;
      },
      { replace: true },
    );
  }, [linkedId, mobile, setParams]);
  if (!itemId) return null;
  return (
    <Suspense fallback={null}>
      <LinkedSnoozeDialog
        itemId={itemId}
        onClose={() => setItemId(undefined)}
      />
    </Suspense>
  );
}
