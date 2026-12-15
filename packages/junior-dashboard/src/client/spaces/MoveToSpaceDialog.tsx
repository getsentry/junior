import { lazy, Suspense } from "react";
import type { SpaceRefReport } from "@sentry/junior/api/schema";

const MoveToSpaceDialogContent = lazy(() =>
  import("./MoveToSpaceDialogContent").then((module) => ({
    default: module.MoveToSpaceDialogContent,
  })),
);

export type MoveToSpaceDialogProps = {
  threadId: string;
  current: SpaceRefReport | null;
  onClose(): void;
};

export function MoveToSpaceDialog(props: MoveToSpaceDialogProps) {
  return (
    <Suspense fallback={null}>
      <MoveToSpaceDialogContent {...props} />
    </Suspense>
  );
}
