import { threadTurnIsActive } from "./turnActivity";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getDashboardAgentName } from "../agentName";
import { useDashboardCoreData } from "../api";
import { ClampedPreview } from "../components/ClampedPreview";
import { DetailsPanel } from "../components/DetailsPanel";
import { ShimmerText } from "../components/ShimmerText";
import { Button } from "../components/ui/button";
import { DisplayText } from "../display-text/DisplayText";
import { DashboardApiError, post } from "../http";
import {
  acceptedThreadMessageSchema,
  startQuickQuestionResponseSchema,
  type ThreadDetailReport,
} from "@sentry/junior/api/schema";
import { cn } from "../styles";
import { ThreadComposer } from "./ThreadComposer";
import { threadDetailQueryKey, threadDetailQueryOptions } from "./queries";
import {
  isDeliberateSelection,
  markdownQuote,
  selectionMarkdown,
} from "./selectionQuote";
import { TranscriptMessageShell } from "./TranscriptMessageShell";

const HIGHLIGHT_NAME = "quick-question";
const STARTER_PROMPTS = ["Explain this", "Is this right?", "What's the risk?"];
const QUOTE_PREVIEW_LINES = 5;

type QuickQuestionMessage = { role: "user" | "assistant"; text: string };

type QuickQuestionSelection = {
  messageId: string;
  quote: string;
  range: Range;
};

type QuickQuestionSend = {
  failed?: boolean;
  idempotencyKey: string;
  text: string;
};

type QuickQuestionThread = QuickQuestionSelection & {
  threadId: string;
  forkId?: string;
  id: string;
  asked: string[];
  askedAtMs?: number;
  sending?: QuickQuestionSend;
};

function setHighlight(range: Range | undefined) {
  if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
  if (range) CSS.highlights.set(HIGHLIGHT_NAME, new Highlight(range));
  else CSS.highlights.delete(HIGHLIGHT_NAME);
}

const MAX_QUOTE_CHARS = 4_000;

function readSelection(
  root: HTMLElement | null,
): QuickQuestionSelection | undefined {
  const selection = window.getSelection();
  if (!root || !selection || selection.isCollapsed || !selection.rangeCount)
    return undefined;
  const quote = selection.toString().trim().slice(0, MAX_QUOTE_CHARS).trim();
  if (!isDeliberateSelection(quote)) return undefined;
  const range = selection.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const element = node instanceof Element ? node : node.parentElement;
  const message = element?.closest<HTMLElement>(
    "[data-quick-question-message-id]",
  );
  const messageId = message?.dataset["quickQuestionMessageId"];
  if (!message || !messageId || !root.contains(message)) return undefined;
  return { messageId, quote, range: range.cloneRange() };
}

const SELECTION_SETTLE_MS = 300;
const TOUCH_GAP_PX = 24;

type SelectionMenu = {
  rect: DOMRect;
  selection: QuickQuestionSelection;
  touch: boolean;
};

function sameRange(a: Range, b: Range): boolean {
  return (
    a.compareBoundaryPoints(Range.START_TO_START, b) === 0 &&
    a.compareBoundaryPoints(Range.END_TO_END, b) === 0
  );
}

export function QuickQuestionSelectionButton(props: {
  rootRef: RefObject<HTMLElement | null>;
  onAsk(selection: QuickQuestionSelection): void;
  onRespond?(quote: string): void;
}) {
  const { rootRef, onAsk, onRespond } = props;
  const [menu, setMenu] = useState<SelectionMenu>();
  const shownRef = useRef<SelectionMenu>(undefined);
  const pressingMenuRef = useRef(false);
  const place = useCallback((next: SelectionMenu | undefined) => {
    shownRef.current = next;
    setMenu(next);
  }, []);
  useEffect(() => {
    let timer: number | undefined;
    let touch = false;
    let mousePressed = false;
    const show = () => {
      if (pressingMenuRef.current) return;
      window.clearTimeout(timer);
      const selection = readSelection(rootRef.current);
      place(
        selection && {
          rect: selection.range.getBoundingClientRect(),
          selection,
          touch,
        },
      );
    };
    const hideUntilSettled = () => {
      if (pressingMenuRef.current) return;
      place(undefined);
      window.clearTimeout(timer);
      if (!mousePressed) timer = window.setTimeout(show, SELECTION_SETTLE_MS);
    };
    const onSelectionChange = () => {
      if (pressingMenuRef.current) return;
      const next = readSelection(rootRef.current);
      if (!next) {
        window.clearTimeout(timer);
        place(undefined);
      } else if (
        !shownRef.current ||
        !sameRange(shownRef.current.selection.range, next.range)
      ) {
        hideUntilSettled();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      touch = event.pointerType !== "mouse";
      mousePressed = event.pointerType === "mouse";
      pressingMenuRef.current = false;
    };
    const onPointerUp = () => {
      mousePressed = false;
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerUp, true);
    document.addEventListener("mouseup", show);
    document.addEventListener("keyup", show);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("scroll", hideUntilSettled, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerUp, true);
      document.removeEventListener("mouseup", show);
      document.removeEventListener("keyup", show);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("scroll", hideUntilSettled, true);
    };
  }, [place, rootRef]);
  const menuRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = menuRef.current;
    if (!element) return;
    element.style.marginLeft = "0px";
    const { left, right } = element.getBoundingClientRect();
    const shift = Math.max(
      8 - left,
      Math.min(0, window.innerWidth - 8 - right),
    );
    element.style.marginLeft = `${shift}px`;
  }, [menu]);
  if (!menu) return null;
  const take = (act: (selection: QuickQuestionSelection) => void) => {
    pressingMenuRef.current = false;
    place(undefined);
    window.getSelection()?.removeAllRanges();
    act(menu.selection);
  };
  const { rect } = menu;
  const below = menu.touch || rect.top < 56;
  return createPortal(
    <div
      className={cn(
        "fixed z-50 flex -translate-x-1/2 gap-1 rounded-lg border border-dashboard-border-emphasis bg-dashboard-surface-raised p-1 shadow-lg",
        !below && "-translate-y-full",
      )}
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={() => {
        pressingMenuRef.current = true;
      }}
      ref={menuRef}
      style={{
        left: rect.left + rect.width / 2,
        top: below
          ? Math.min(
              rect.bottom + (menu.touch ? TOUCH_GAP_PX : 8),
              window.innerHeight - 56,
            )
          : rect.top - 8,
      }}
    >
      <Button
        className="h-8 text-dashboard-text"
        onClick={() => take(onAsk)}
        variant="ghost"
      >
        Quick question
      </Button>
      {onRespond ? (
        <Button
          className="h-8 text-dashboard-text"
          onClick={() =>
            take(({ range }) =>
              onRespond(markdownQuote(selectionMarkdown(range))),
            )
          }
          variant="ghost"
        >
          Respond
        </Button>
      ) : null}
    </div>,
    document.body,
  );
}

function useAskQuickQuestion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (args: {
      forkId?: string | undefined;
      idempotencyKey: string;
      messageId: string;
      quote: string;
      sourceConversationId: string;
      text: string;
      threadKey: string;
    }) => {
      const forkId =
        args.forkId ??
        (
          await post(
            startQuickQuestionResponseSchema,
            `/api/threads/${encodeURIComponent(args.sourceConversationId)}/quick-questions`,
            {
              idempotencyKey: args.threadKey,
              messageId: args.messageId,
              quote: args.quote,
            },
          )
        ).threadId;
      return post(
        acceptedThreadMessageSchema,
        `/api/threads/${encodeURIComponent(forkId)}/messages`,
        { idempotencyKey: args.idempotencyKey, message: args.text },
      );
    },
    onSuccess: (accepted) =>
      queryClient.invalidateQueries({
        queryKey: threadDetailQueryKey(accepted.threadId),
      }),
  });
}

export function useQuickQuestionThread(threadId: string) {
  const [saved, setThread] = useState<QuickQuestionThread>();
  const thread = saved?.threadId === threadId ? saved : undefined;
  const ask = useAskQuickQuestion();
  const { mutateAsync, reset } = ask;

  const open = useCallback(
    (selection: QuickQuestionSelection) => {
      reset();
      setHighlight(selection.range);
      setThread({
        ...selection,
        asked: [],
        threadId,
        id: crypto.randomUUID(),
      });
    },
    [threadId, reset],
  );
  const close = useCallback(() => {
    reset();
    setHighlight(undefined);
    setThread(undefined);
  }, [reset]);
  useEffect(
    () => () => {
      setHighlight(undefined);
      setThread(undefined);
    },
    [threadId],
  );

  const submit = useCallback(
    async (text: string, idempotencyKey: string) => {
      if (!thread) return;
      const send: QuickQuestionSend = { idempotencyKey, text };
      const update = (
        next: (current: QuickQuestionThread) => QuickQuestionThread,
      ) =>
        setThread((current) =>
          current?.id === thread.id ? next(current) : current,
        );
      update((current) => ({ ...current, sending: send }));
      let accepted;
      try {
        accepted = await mutateAsync({
          forkId: thread.forkId,
          idempotencyKey,
          messageId: thread.messageId,
          quote: thread.quote,
          sourceConversationId: threadId,
          text,
          threadKey: thread.id,
        });
      } catch {
        update((current) =>
          current.sending === send
            ? { ...current, sending: { ...send, failed: true } }
            : current,
        );
        return;
      }
      update((current) => ({
        ...current,
        asked: [...current.asked, text],
        askedAtMs: Date.now(),
        forkId: accepted.threadId,
        sending: current.sending === send ? undefined : current.sending,
      }));
    },
    [threadId, mutateAsync, thread],
  );

  return {
    close,
    error: ask.error,
    open,
    pending: ask.isPending,
    submit,
    thread,
  };
}

function forkThreadMessages(
  snapshot: ThreadDetailReport | undefined,
  replyMessageId: string,
): QuickQuestionMessage[] {
  const messages = (snapshot?.events ?? []).flatMap(({ data }) =>
    data.type === "message" &&
    (data.role === "user" || data.role === "assistant") &&
    data.text
      ? [{ id: data.messageId, role: data.role, text: data.text }]
      : [],
  );
  const reply = messages.findIndex((message) => message.id === replyMessageId);
  return messages.slice(reply + 1);
}

export function QuickQuestionPanel(props: {
  threadId: string;
  error: Error | null;
  onClose(): void;
  onSubmit(text: string, idempotencyKey: string): Promise<void>;
  pending: boolean;
  thread: QuickQuestionThread;
}) {
  const { thread } = props;
  const scrollerRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const me = useDashboardCoreData().data?.me.user;
  const viewerName = me?.name?.trim() || me?.email || "You";
  const agentName = getDashboardAgentName();
  const { sending } = thread;
  const failed = sending?.failed ? sending : undefined;
  const fork = useQuery(
    threadDetailQueryOptions(thread.forkId, {
      fastPollUntilMs: thread.askedAtMs && thread.askedAtMs + 10_000,
    }),
  ).data;
  const saved = forkThreadMessages(fork, thread.messageId);
  const unsaved = [
    ...thread.asked.slice(
      saved.filter((message) => message.role === "user").length,
    ),
    ...(sending && !failed ? [sending.text] : []),
  ].map((text) => ({ role: "user" as const, text }));
  const messages = [...saved, ...unsaved];
  const thinking =
    unsaved.length > 0 ||
    (threadTurnIsActive(fork) && messages.at(-1)?.role === "user");
  const busy = props.pending || thinking;
  const quickQuestionConversation = useMemo(
    () => ({ threadId: props.threadId }),
    [props.threadId],
  );

  useEffect(() => {
    footerRef.current
      ?.querySelector<HTMLElement>("[contenteditable='true'], textarea")
      ?.focus();
  }, [thread.id]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller) scroller.scrollTop = scroller.scrollHeight;
  }, [messages.length, thinking]);

  return (
    <DetailsPanel
      label="Quick question"
      sheetTitle="Quick question"
      onClose={props.onClose}
      title={
        <h2 className="m-0 font-sans text-sm font-semibold text-dashboard-text">
          Quick question
        </h2>
      }
    >
      <div className="grid h-full min-h-0 grid-rows-[minmax(0,1fr)_auto]">
        <div
          className="grid content-start grid-cols-[minmax(0,1fr)] gap-5 overflow-y-auto px-4 py-4"
          ref={scrollerRef}
        >
          <blockquote className="m-0 border-l-2 border-dashboard-accent pl-2.5 text-sm text-dashboard-text-muted">
            <ClampedPreview
              className="leading-relaxed break-words whitespace-pre-wrap"
              key={thread.id}
              label="quote"
              lines={QUOTE_PREVIEW_LINES}
            >
              {thread.quote.replace(/\n\s*\n/g, "\n")}
            </ClampedPreview>
          </blockquote>
          {messages.length === 0 && !failed && !props.pending ? (
            <div className="flex flex-wrap gap-2">
              {STARTER_PROMPTS.map((prompt) => (
                <Button
                  variant="outline"
                  className="h-7 rounded-full px-2.5 text-xs"
                  key={prompt}
                  onClick={() =>
                    void props.onSubmit(prompt, crypto.randomUUID())
                  }
                >
                  {prompt}
                </Button>
              ))}
            </div>
          ) : (
            messages.map((message, index) => (
              <TranscriptMessageShell
                actor={message.role === "user" ? viewerName : agentName}
                avatarUrl={message.role === "user" ? me?.avatarUrl : undefined}
                key={index}
                role={message.role}
              >
                <span
                  className={
                    message.role === "user"
                      ? "text-sm font-semibold text-dashboard-text"
                      : "text-sm font-semibold text-dashboard-accent-text"
                  }
                >
                  {message.role === "user" ? viewerName : agentName}
                </span>
                <DisplayText chat text={message.text} />
              </TranscriptMessageShell>
            ))
          )}
          {failed ? (
            <TranscriptMessageShell
              actor={viewerName}
              avatarUrl={me?.avatarUrl}
              role="user"
            >
              <span className="text-sm font-semibold text-dashboard-text">
                {viewerName}
              </span>
              <DisplayText chat text={failed.text} />
              <div className="flex min-w-0 items-center gap-2" role="alert">
                <p className="m-0 font-sans text-xs text-red-300/80">
                  {(props.error instanceof DashboardApiError &&
                    props.error.apiError) ||
                    "Could not send."}
                </p>
                <Button
                  className="text-xs font-medium text-dashboard-accent-text/90 underline-offset-2 focus-visible:outline-offset-1"
                  onClick={() =>
                    void props.onSubmit(failed.text, failed.idempotencyKey)
                  }
                  variant="link"
                >
                  Retry
                </Button>
              </div>
            </TranscriptMessageShell>
          ) : null}
          {thinking ? (
            <TranscriptMessageShell actor={agentName} role="assistant">
              <span className="text-sm font-semibold text-dashboard-accent-text">
                {agentName}
              </span>
              <ShimmerText active className="text-sm text-dashboard-text-muted">
                Thinking…
              </ShimmerText>
            </TranscriptMessageShell>
          ) : null}
        </div>
        <div className="grid gap-1.5 px-3 pt-2 pb-2" ref={footerRef}>
          <ThreadComposer
            compact
            conversation={quickQuestionConversation}
            disabled={busy}
            draftId={`quick-question:${props.threadId}`}
            key={thread.id}
            label="Quick question"
            onSubmit={props.onSubmit}
            placeholder={
              messages.length ? "Ask a follow-up…" : "Ask a quick question…"
            }
            submitLabel="Ask"
          />
          <p className="truncate pl-1 text-xs text-dashboard-text-muted">
            Closing discards this question.
          </p>
        </div>
      </div>
    </DetailsPanel>
  );
}
