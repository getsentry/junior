import { lazy, Suspense } from "react";

const ContinueInSlackDialogContent = lazy(() =>
  import("./ContinueInSlackDialogContent").then((module) => ({
    default: module.ContinueInSlackDialogContent,
  })),
);

export type ContinueInSlackDialogProps = {
  threadId: string;
  onClose(): void;
};

export function ContinueInSlackDialog(props: ContinueInSlackDialogProps) {
  return (
    <Suspense fallback={null}>
      <ContinueInSlackDialogContent {...props} />
    </Suspense>
  );
}
