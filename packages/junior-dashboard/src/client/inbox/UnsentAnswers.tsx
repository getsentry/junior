import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { InboxItemPayload } from "@sentry/junior/api/schema";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "../components/ui/alert-dialog";
import { itemThreadId, inboxItemTitleText } from "./inboxItemFormat";

type UnsentAnswers = {
  threadId: string;
  titles: Map<string, string>;
};

const UnsentAnswersContext = createContext<UnsentAnswers | undefined>(
  undefined,
);

export function UnsentAnswersProvider(props: {
  children: ReactNode;
  threadId: string;
}) {
  const value = useMemo(
    () => ({ threadId: props.threadId, titles: new Map() }),
    [props.threadId],
  );
  return (
    <UnsentAnswersContext.Provider value={value}>
      {props.children}
    </UnsentAnswersContext.Provider>
  );
}

export function useReportUnsentAnswer(item: InboxItemPayload, unsent: boolean) {
  const context = useContext(UnsentAnswersContext);
  const key = useId();
  const closesOnReply =
    item.kind === "action" &&
    item.status === "open" &&
    item.canAct &&
    !item.assignedToEveryone &&
    itemThreadId(item) === context?.threadId;
  const title = inboxItemTitleText(item);
  useEffect(() => {
    if (!context || !closesOnReply || !unsent) return;
    context.titles.set(key, title);
    return () => {
      context.titles.delete(key);
    };
  }, [closesOnReply, context, key, title, unsent]);
}

export function useConfirmUnsentAnswers() {
  const context = useContext(UnsentAnswersContext);
  const [open, setOpen] = useState(false);
  const [titles, setTitles] = useState<string[]>([]);
  const resolveRef = useRef<(send: boolean) => void>(undefined);

  const confirmSubmit = useCallback(() => {
    const unsent = [...(context?.titles.values() ?? [])];
    if (unsent.length === 0) return undefined;
    setTitles(unsent);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      resolveRef.current = resolve;
    });
  }, [context]);

  const close = (send: boolean) => {
    resolveRef.current?.(send);
    resolveRef.current = undefined;
    setOpen(false);
  };

  const dialog = (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open) close(false);
      }}
      open={open}
    >
      <AlertDialogContent>
        <AlertDialogTitle>Send without your answers?</AlertDialogTitle>
        <AlertDialogDescription>
          {titles.length === 1 ? (
            <>
              Your answers to{" "}
              <strong className="font-medium text-dashboard-text">
                {titles[0]}
              </strong>{" "}
              are not sent. This message closes that inbox item, and the answers
              are lost.
            </>
          ) : (
            `Your answers to ${titles.length} inbox items are not sent. This message closes those items, and the answers are lost.`
          )}
        </AlertDialogDescription>
        <AlertDialogFooter>
          <AlertDialogCancel>Go back</AlertDialogCancel>
          <AlertDialogAction onClick={() => close(true)} variant="destructive">
            Send message
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { confirmSubmit, dialog };
}
