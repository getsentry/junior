import {
  COMPOSER_FILE_LIMIT,
  ComposerFiles,
  composerFilesFit,
} from "./ComposerFiles";
import type { ArtifactComments } from "@sentry/junior/api/schema";
import {
  ComposerArtifactComments,
  useArtifactComments,
} from "./artifactComments";
import {
  subscribeToTouchKeyboard,
  touchKeyboardMatches,
} from "./touchKeyboard";
import { selectedTextLength, useComposerPaste } from "./composerPaste";
import {
  memo,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
  type Ref,
} from "react";
import { flushSync } from "react-dom";
import { Paperclip, Send, Square } from "lucide-react";

import { Button } from "../components/ui/button";
import { Spinner } from "../components/ui/spinner";
import { BareTextarea } from "../components/ui/textarea";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../components/ui/tooltip";
import { useDashboardOnline } from "../connection";
import { cn, dashboardComposerSurfaceClass } from "../styles";
import { useComposerAutocorrect } from "./composerAutocorrect";
import { useComposerLiveMarkdown } from "./composerLiveMarkdownSetting";
import {
  mentionablePersonSchema,
  type MentionablePerson,
} from "@sentry/junior/api/schema";
import { ComposerThreadContext, type ComposerThread } from "./ComposerMention";
import {
  composerReferenceSchema,
  referenceText,
  splitComposerText,
  type ComposerReference,
} from "./composerReferences";
import type ComposerEditor from "./composer-editor/ComposerEditor";
import type { ComposerEditorHandle } from "./composer-editor/ComposerEditor";
import editorChunkUrl from "./composer-editor/editorChunkUrl";
import { useSwipeDownToBlur } from "./useSwipeDownToBlur";
import { useComposerFileDrop } from "./useComposerFileDrop";
import { getDashboardAgentName } from "../agentName";

const DRAFT_MAX_LENGTH = 32_000;

type ComposerEditorModule = typeof import("./composer-editor/ComposerEditor");
type ComposerEditorLoad = { module: ComposerEditorModule } | { failed: true };

function isComposerEditorModule(value: unknown): value is ComposerEditorModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "default" in value &&
    typeof value.default === "function"
  );
}

const loadComposerEditor = (attempt = 0): Promise<ComposerEditorLoad> => {
  const load =
    attempt > 0 && editorChunkUrl
      ? import(/* @vite-ignore */ `${editorChunkUrl}?retry=${attempt}`).then(
          (module: unknown) => {
            if (!isComposerEditorModule(module)) {
              throw new Error(`${editorChunkUrl} is not the composer editor`);
            }
            return module;
          },
        )
      : import("./composer-editor/ComposerEditor");
  return load.then(
    (module) => ({ module }),
    () => ({ failed: true }),
  );
};
const composerEditorLoad = loadComposerEditor();

const EDITOR_RETRY_MS = 10_000;
const DRAFT_STORAGE_PREFIX = "junior:dashboard:conversation-draft:";
const DRAFT_STORAGE_DEBOUNCE_MS = 250;
type ThreadDraft = {
  hasFiles?: boolean;
  idempotencyKey: string;
  lastSubmittedText: string;
  people?: MentionablePerson[] | undefined;
  references?: ComposerReference[] | undefined;
  text: string;
};

type ThreadAttempt = {
  files?: File[] | undefined;
  idempotencyKey: string;
  lastSubmittedText: string;
};

export function threadAttemptForSubmit(
  current: ThreadAttempt,
  text: string,
  files?: File[],
  hasComments?: boolean,
): ThreadAttempt {
  if (
    !hasComments &&
    text === current.lastSubmittedText &&
    files === current.files
  )
    return current;
  return {
    idempotencyKey: crypto.randomUUID(),
    lastSubmittedText: text,
    files,
  };
}

export type ThreadComposerHandle = {
  appendText(text: string): void;
  canRestoreFiles(files: readonly File[]): boolean;
  focus(): void;
  restoreMessage(message: { files?: File[]; text: string }): void;
};

type ThreadComposerProps = {
  disabled?: boolean;
  draftId: string;
  error?: string | undefined;
  footerStart?: ReactNode;
  compact?: boolean;
  conversation?: ComposerThread | undefined;
  label: string;
  placeholder?: string | undefined;
  holdDraftUntilAccept?: boolean;
  ref?: Ref<ThreadComposerHandle>;
  submitLabel: string;
  beforeSubmit?: () => Promise<boolean> | undefined;
  onFocus?: () => void;
  onSubmit(
    message: string,
    idempotencyKey: string,
    files?: File[],
    artifactComments?: ArtifactComments,
  ): Promise<void>;
  onSubmitStart?: () => void;
  onStop?: (() => Promise<string | undefined>) | undefined;
  stopPending?: boolean;
};

export const ThreadComposer = memo(function ConversationComposer(
  props: ThreadComposerProps,
) {
  const storageKey = draftStorageKey(props.draftId);
  const [initialDraft] = useState<ThreadDraft>(() =>
    readStoredDraft(storageKey),
  );
  const [holdPending, setHoldPending] = useState(false);
  const [canSend, setCanSend] = useState(() =>
    Boolean(initialDraft.text.trim()),
  );
  const [files, setFiles] = useState<File[]>([]);
  const filesRef = useRef(files);
  const commentsStore = useArtifactComments();
  const artifactComments = props.compact ? null : commentsStore;
  const artifactCommentsRef = useRef(artifactComments);
  artifactCommentsRef.current = artifactComments;
  const [fileError, setFileError] = useState<string>();
  const formRef = useRef<HTMLFormElement>(null);
  const replyLayout = !props.footerStart && !props.compact;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const online = useDashboardOnline();
  const [autocorrect] = useComposerAutocorrect();
  const [liveMarkdown] = useComposerLiveMarkdown();
  const enterSends = !useSyncExternalStore(
    subscribeToTouchKeyboard,
    touchKeyboardMatches,
    () => false,
  );
  const [Editor, setEditor] = useState<typeof ComposerEditor>();
  const [editorLoadAttempt, setEditorLoadAttempt] = useState(0);
  const editorRef = useRef<ComposerEditorHandle>(null);
  const editorElementRef = useRef<HTMLDivElement>(null);
  const standInRef = useRef<HTMLTextAreaElement>(null);
  useSwipeDownToBlur(editorElementRef);
  useSwipeDownToBlur(standInRef);
  useLayoutEffect(() => {
    if (standInRef.current) fitToText(standInRef.current);
  }, [Editor]);
  const draftRef = useRef(initialDraft);
  const peopleRef = useRef(
    new Map(initialDraft.people?.map((person) => [person.slackUserId, person])),
  );
  const referencesRef = useRef(
    new Map(
      initialDraft.references?.map((reference) => [
        referenceText(reference),
        reference,
      ]),
    ),
  );
  const canSendRef = useRef(canSend);
  const storageTimerRef = useRef<number | undefined>(undefined);
  const attemptRef = useRef<ThreadAttempt>({
    idempotencyKey: initialDraft.idempotencyKey,
    lastSubmittedText: initialDraft.lastSubmittedText,
  });
  const submittingRef = useRef(false);
  const confirmingRef = useRef(false);
  const stoppingRef = useRef(false);
  const sendLocked = Boolean(props.disabled) || holdPending;

  useEffect(() => {
    return () => {
      if (storageTimerRef.current !== undefined) {
        window.clearTimeout(storageTimerRef.current);
      }
      storeDraft(storageKey, draftRef.current);
    };
  }, [storageKey]);

  useEffect(() => {
    if (Editor || !online) return;
    let current = true;
    let retryTimer: number | undefined;
    const load =
      editorLoadAttempt === 0
        ? composerEditorLoad
        : loadComposerEditor(editorLoadAttempt);
    void load.then((result) => {
      if (!current) return;
      if ("module" in result) {
        setEditor(() => result.module.default);
        return;
      }
      retryTimer = window.setTimeout(
        () => setEditorLoadAttempt((attempt) => attempt + 1),
        EDITOR_RETRY_MS,
      );
    });
    return () => {
      current = false;
      window.clearTimeout(retryTimer);
    };
  }, [Editor, online, editorLoadAttempt]);

  const updateCanSend = (text: string) => {
    const nextCanSend = Boolean(text.trim());
    if (canSendRef.current === nextCanSend) return;
    canSendRef.current = nextCanSend;
    setCanSend(nextCanSend);
  };

  const replaceFiles = (next: File[]) => {
    filesRef.current = next;
    setFiles(next);
  };
  const addFiles = (added: File[]) => {
    if (!added.length || sendLocked) return;
    const next = [...filesRef.current];
    const rejected = added.filter((file) => {
      if (!composerFilesFit([...next, file])) return true;
      next.push(file);
      return false;
    });
    if (next.length > filesRef.current.length) replaceFiles(next);
    const [first, ...more] = rejected;
    setFileError(
      first
        ? `${more.length ? `${rejected.length} files` : first.name} did not fit. Attach ${COMPOSER_FILE_LIMIT}. Files cannot be empty.`
        : undefined,
    );
    focusField();
  };
  const dragging = useComposerFileDrop(formRef, {
    disabled: Boolean(props.compact),
    locked: sendLocked,
    onDrop: addFiles,
  });

  const { closeUnfold, takePaste, unfoldPaste } = useComposerPaste({
    addFiles,
    draftLength: () => draftRef.current.text.length,
    files: () => filesRef.current,
    locked: sendLocked,
    maxLength: DRAFT_MAX_LENGTH,
    removeFile: (removed) => {
      replaceFiles(filesRef.current.filter((file) => file !== removed));
      setFileError(undefined);
    },
  });

  const focusField = () => {
    if (editorRef.current) editorRef.current.focus();
    else standInRef.current?.focus({ preventScroll: true });
  };

  const writeField = (text: string, caretAtEnd = false) => {
    if (editorRef.current) {
      editorRef.current.setText(text, { caretAtEnd });
      return;
    }
    const field = standInRef.current;
    if (!field) return;
    field.value = text;
    fitToText(field);
    if (!caretAtEnd) return;
    field.focus({ preventScroll: true });
    field.setSelectionRange(text.length, text.length);
  };

  const draftChips = (text: string) =>
    text.includes("<")
      ? chipsIn(text, peopleRef.current, referencesRef.current)
      : { people: undefined, references: undefined };

  const scheduleDraftStorage = () => {
    if (storageTimerRef.current !== undefined) {
      window.clearTimeout(storageTimerRef.current);
    }
    storageTimerRef.current = window.setTimeout(() => {
      storageTimerRef.current = undefined;
      storeDraft(storageKey, draftRef.current);
    }, DRAFT_STORAGE_DEBOUNCE_MS);
  };

  const setMessage = (text: string) => {
    const current = draftRef.current;
    if (current.text === text) return;
    closeUnfold();
    draftRef.current = { ...current, ...draftChips(text), text };
    updateCanSend(text);
    scheduleDraftStorage();
  };

  const replaceMessage = (draft: ThreadDraft, caretAtEnd = false) => {
    closeUnfold();
    draftRef.current = { ...draft, ...draftChips(draft.text) };
    writeField(draft.text, caretAtEnd);
    updateCanSend(draft.text);
  };

  const canSubmit = () =>
    Boolean(
      draftRef.current.text.trim() ||
      filesRef.current.length ||
      artifactCommentsRef.current?.comments.length,
    ) &&
    online &&
    !submittingRef.current &&
    !confirmingRef.current &&
    !sendLocked;

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSubmit()) return;
    const confirmation = props.beforeSubmit?.();
    if (confirmation) {
      confirmingRef.current = true;
      let confirmed: boolean;
      try {
        confirmed = await confirmation;
      } finally {
        confirmingRef.current = false;
      }
      if (!confirmed) return;
    }
    const text = draftRef.current.text.trim();
    const submittedFiles = filesRef.current;
    const comments = artifactCommentsRef.current;
    const submittedComments = comments?.message();
    if (!text && !submittedFiles.length && !submittedComments) return;

    const attempt = threadAttemptForSubmit(
      attemptRef.current,
      text,
      submittedFiles.length ? submittedFiles : undefined,
      Boolean(submittedComments),
    );
    attemptRef.current = attempt;
    const send = () =>
      props.onSubmit(
        text,
        attempt.idempotencyKey,
        submittedFiles.length ? submittedFiles : undefined,
        submittedComments,
      );
    const clear = () => {
      comments?.clear();
      const nextAttempt = emptyDraft();
      const clearedDraft: ThreadDraft = { ...nextAttempt, text: "" };
      replaceMessage(clearedDraft);
      replaceFiles([]);
      setFileError(undefined);
      storeDraft(storageKey, clearedDraft);
      attemptRef.current = nextAttempt;
    };
    submittingRef.current = true;
    props.onSubmitStart?.();

    if (props.holdDraftUntilAccept) {
      const heldDraft: ThreadDraft = {
        ...draftRef.current,
        idempotencyKey: attempt.idempotencyKey,
        lastSubmittedText: attempt.lastSubmittedText,
        hasFiles: submittedFiles.length > 0,
      };
      draftRef.current = heldDraft;
      storeDraft(storageKey, heldDraft);
      setHoldPending(true);
      try {
        await send();
      } catch {
        flushSync(() => setHoldPending(false));
        focusField();
        return;
      } finally {
        submittingRef.current = false;
        setHoldPending(false);
      }
      clear();
      return;
    }

    clear();
    focusField();
    queueMicrotask(() => {
      submittingRef.current = false;
    });
    await send().catch(() => {});
  };

  const prependDraftText = (text: string) => {
    replaceMessage(withPrependedText(draftRef.current, text));
    storeDraft(storageKey, draftRef.current);
  };

  const stopTurn = async () => {
    if (!props.onStop || stoppingRef.current) return;
    stoppingRef.current = true;
    let restored: string | undefined;
    try {
      restored = await props.onStop();
    } catch {
      return;
    } finally {
      stoppingRef.current = false;
    }
    if (!restored) return;
    prependDraftText(restored);
    focusField();
  };

  useImperativeHandle(props.ref, () => ({
    appendText: (text) => {
      const draft = draftRef.current.text.trimEnd();
      const next = {
        ...draftRef.current,
        text: `${draft && `${draft}\n\n`}${text}\n\n`,
      };
      replaceMessage(next, true);
      storeDraft(storageKey, draftRef.current);
    },
    canRestoreFiles: (restored) =>
      !restored.length || composerFilesFit([...restored, ...filesRef.current]),
    focus: focusField,
    restoreMessage: (message) => {
      if (message.text.trim()) prependDraftText(message.text);
      const restoredFiles = message.files ?? [];
      if (restoredFiles.length) {
        const merged = [...restoredFiles];
        for (const file of filesRef.current) {
          if (composerFilesFit([...merged, file])) merged.push(file);
        }
        if (merged.length < restoredFiles.length + filesRef.current.length) {
          setFileError("Some draft files did not fit. Add them again.");
        }
        replaceFiles(merged);
      }
      focusField();
    },
  }));

  const placeholder =
    props.placeholder ?? `Message ${getDashboardAgentName()}…`;
  const fieldClass = cn(
    "min-h-12 max-h-28 w-full overflow-y-auto border-0 bg-transparent outline-none",
    props.compact
      ? "md:max-h-[min(calc(8lh_+_1.5rem),30dvh)]"
      : "md:max-h-[min(calc(12lh_+_1.5rem),40dvh)]",
    replyLayout ? "md:tall:min-h-14" : !props.compact && "md:min-h-14",
  );
  const textClass = cn(
    "px-3 py-3 font-sans text-base leading-relaxed text-dashboard-text",
    props.compact ? "md:text-sm" : "md:px-4",
    replyLayout && "md:py-2 md:tall:py-3",
  );
  const standIn = (
    <BareTextarea
      aria-label={props.label}
      autoCapitalize={autocorrect ? "sentences" : "off"}
      autoComplete={autocorrect ? undefined : "off"}
      autoCorrect={autocorrect ? "on" : "off"}
      className={cn(
        fieldClass,
        textClass,
        "resize-none placeholder:text-dashboard-text-faint",
      )}
      defaultValue={draftRef.current.text}
      disabled={holdPending}
      enterKeyHint={enterSends ? "send" : "enter"}
      inputMode="text"
      maxLength={DRAFT_MAX_LENGTH}
      onChange={(event) => {
        fitToText(event.target);
        setMessage(event.target.value);
      }}
      onFocus={props.onFocus}
      onKeyDown={(event) => {
        if (event.key === "Backspace" && !event.nativeEvent.isComposing) {
          const field = event.currentTarget;
          const text = unfoldPaste(selectedTextLength(field));
          if (text === undefined) return;
          event.preventDefault();
          field.setRangeText(
            text,
            field.selectionStart,
            field.selectionEnd,
            "end",
          );
          fitToText(field);
          setMessage(field.value);
          return;
        }
        if (
          enterSends &&
          event.key === "Enter" &&
          !event.shiftKey &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          void submit();
        }
      }}
      onPaste={(event) => {
        if (
          props.compact ||
          !takePaste(
            event.clipboardData,
            selectedTextLength(event.currentTarget),
          )
        ) {
          return;
        }
        event.preventDefault();
      }}
      placeholder={placeholder}
      ref={standInRef}
      rows={1}
      spellCheck={autocorrect}
    />
  );

  return (
    <div className="grid min-w-0 gap-1.5">
      {props.error ? (
        <div
          aria-live="polite"
          className="min-w-0 font-sans text-xs leading-relaxed text-rose-300"
        >
          {props.error}
        </div>
      ) : null}
      <form
        className={cn(
          props.footerStart
            ? "block overflow-hidden focus-within:border-dashboard-focus/45 focus-within:ring-1 focus-within:ring-dashboard-focus/25"
            : "grid grid-cols-[minmax(0,1fr)_auto] items-end overflow-hidden focus-within:border-dashboard-accent/35 focus-within:ring-1 focus-within:ring-dashboard-focus/35",
          replyLayout && "md:block",
          dashboardComposerSurfaceClass,
          dragging && "relative ring-2 ring-dashboard-focus",
        )}
        onSubmit={submit}
        ref={formRef}
      >
        {artifactComments?.comments.length ? (
          <ComposerArtifactComments store={artifactComments} />
        ) : null}
        {fileError ? (
          <div
            role="alert"
            className="col-span-full px-3 pt-3 font-sans text-xs leading-relaxed text-rose-300"
          >
            {fileError}
          </div>
        ) : null}
        {files.length ? (
          <ComposerFiles
            files={files}
            disabled={sendLocked}
            onRemove={(index) => {
              if (sendLocked) return;
              replaceFiles(filesRef.current.filter((_, i) => i !== index));
              setFileError(undefined);
            }}
          />
        ) : null}
        {dragging ? (
          <div
            role="status"
            className="pointer-events-none absolute inset-0 z-10 grid place-items-center bg-dashboard-surface-raised font-sans text-sm text-dashboard-text-muted"
          >
            Drop files to attach
          </div>
        ) : null}
        <input
          aria-label="Choose files"
          className="sr-only"
          multiple
          onChange={(event) => {
            addFiles(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = "";
          }}
          ref={fileInputRef}
          tabIndex={-1}
          type="file"
        />
        <ComposerThreadContext.Provider value={props.conversation}>
          {Editor ? (
            <Editor
              autocorrect={autocorrect}
              className={fieldClass}
              editable={!holdPending}
              elementRef={editorElementRef}
              enterKeyHint={enterSends ? "send" : "enter"}
              enterSends={enterSends}
              label={props.label}
              liveMarkdown={liveMarkdown}
              lookup={{
                origin: window.location.origin,
                person: (slackUserId) => peopleRef.current.get(slackUserId),
                reference: (text) => referencesRef.current.get(text),
              }}
              maxLength={DRAFT_MAX_LENGTH}
              onChange={setMessage}
              onEnter={() => void submit()}
              onFocus={props.onFocus}
              onChip={(chip) => {
                if ("person" in chip) {
                  peopleRef.current.set(chip.person.slackUserId, chip.person);
                } else {
                  referencesRef.current.set(
                    referenceText(chip.reference),
                    chip.reference,
                  );
                }
              }}
              onPaste={props.compact ? undefined : takePaste}
              onUnfoldPaste={unfoldPaste}
              placeholder={placeholder}
              placeholderClassName={textClass}
              readText={() => draftRef.current.text}
              ref={editorRef}
              standInFocused={() =>
                standInRef.current !== null &&
                document.activeElement === standInRef.current
              }
            />
          ) : (
            standIn
          )}
        </ComposerThreadContext.Provider>
        <div
          className={cn(
            "flex min-w-0 items-center gap-3 px-2 py-1.5",
            !props.compact && "md:px-3",
            replyLayout ? "md:tall:py-2" : !props.compact && "md:py-2",
            props.footerStart
              ? "justify-between"
              : "justify-end md:justify-between",
          )}
        >
          <div className="flex min-w-0 items-center gap-3">
            {props.compact ? null : (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      focusableWhenDisabled
                      aria-label="Attach files"
                      disabled={sendLocked}
                      onClick={() => fileInputRef.current?.click()}
                      size="icon"
                      type="button"
                    >
                      <Paperclip aria-hidden="true" size={16} />
                    </Button>
                  }
                />
                <TooltipContent size="compact">
                  Attach files ({COMPOSER_FILE_LIMIT})
                </TooltipContent>
              </Tooltip>
            )}
            {props.footerStart}
            {props.footerStart || props.compact || !enterSends ? null : (
              <div className="hidden min-w-0 font-sans text-xs leading-relaxed text-dashboard-text-muted md:block">
                Enter to send · Shift+Enter for a new line
              </div>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {props.onStop ? (
              <Button
                variant="outline"
                aria-label={props.stopPending ? "Stopping" : "Stop"}
                disabled={props.stopPending || !online}
                onClick={() => void stopTurn()}
              >
                {props.stopPending ? (
                  <Spinner aria-hidden="true" className="size-3" />
                ) : (
                  <Square aria-hidden="true" fill="currentColor" size={12} />
                )}
                <span className="hidden md:inline">Stop</span>
              </Button>
            ) : null}
            <Button
              aria-label={sendLocked ? "Sending message" : props.submitLabel}
              className={cn(
                "disabled:!border-transparent disabled:!bg-dashboard-fill-hover disabled:!text-dashboard-text-muted disabled:!opacity-100",
                props.compact && "w-9 px-0",
              )}
              disabled={
                (!canSend &&
                  !files.length &&
                  !artifactComments?.comments.length) ||
                !online ||
                sendLocked
              }
              variant="default"
              type="submit"
            >
              {sendLocked ? (
                <Spinner aria-hidden="true" className="size-3.5" />
              ) : (
                <Send aria-hidden="true" size={14} />
              )}
              {props.compact ? null : (
                <span className="hidden md:inline">{props.submitLabel}</span>
              )}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
});

function chipsIn(
  text: string,
  people: ReadonlyMap<string, MentionablePerson>,
  references: ReadonlyMap<string, ComposerReference>,
): Pick<ThreadDraft, "people" | "references"> {
  const found = {
    people: new Set<MentionablePerson>(),
    references: new Set<ComposerReference>(),
  };
  for (const part of splitComposerText(text, window.location.origin)) {
    const person =
      "slackUserId" in part ? people.get(part.slackUserId) : undefined;
    const reference =
      "reference" in part
        ? references.get(referenceText(part.reference))
        : undefined;
    if (person) found.people.add(person);
    if (reference) found.references.add(reference);
  }
  return {
    people: found.people.size ? [...found.people] : undefined,
    references: found.references.size ? [...found.references] : undefined,
  };
}

function emptyDraft(): ThreadDraft {
  return {
    idempotencyKey: crypto.randomUUID(),
    lastSubmittedText: "",
    text: "",
  };
}

function fitToText(textarea: HTMLTextAreaElement): void {
  textarea.style.height = "auto";
  textarea.style.height = `${textarea.scrollHeight}px`;
}

function readStoredDraft(storageKey: string): ThreadDraft {
  if (typeof window === "undefined") return emptyDraft();
  try {
    const stored = window.localStorage.getItem(storageKey);
    if (!stored) return emptyDraft();
    const draft: unknown = JSON.parse(stored);
    if (
      typeof draft === "object" &&
      draft !== null &&
      "idempotencyKey" in draft &&
      typeof draft.idempotencyKey === "string" &&
      "text" in draft &&
      typeof draft.text === "string"
    ) {
      const text = draft.text.slice(0, DRAFT_MAX_LENGTH);
      const people =
        "people" in draft
          ? mentionablePersonSchema.array().safeParse(draft.people).data
          : undefined;
      const references =
        "references" in draft
          ? composerReferenceSchema.array().safeParse(draft.references).data
          : undefined;
      const lastSubmittedText =
        "lastSubmittedText" in draft &&
        typeof draft.lastSubmittedText === "string"
          ? draft.lastSubmittedText
          : text.trim();
      return {
        idempotencyKey:
          ("hasFiles" in draft && draft.hasFiles) ||
          ("hasImages" in draft && draft.hasImages)
            ? crypto.randomUUID()
            : draft.idempotencyKey,
        lastSubmittedText,
        people,
        references,
        text,
      };
    }
  } catch {}
  return emptyDraft();
}

function draftStorageKey(draftId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${encodeURIComponent(draftId)}`;
}

function withPrependedText(draft: ThreadDraft, text: string): ThreadDraft {
  return {
    ...draft,
    text: draft.text.trim() ? `${text}\n${draft.text}` : text,
  };
}

export function restoreStoredDraftText(draftId: string, text: string): void {
  if (!text.trim()) return;
  const storageKey = draftStorageKey(draftId);
  storeDraft(storageKey, withPrependedText(readStoredDraft(storageKey), text));
}

export function takeStoredDraftText(draftId: string): string {
  const storageKey = draftStorageKey(draftId);
  const { text } = readStoredDraft(storageKey);
  storeDraft(storageKey, { ...emptyDraft(), text: "" });
  return text;
}

function storeDraft(storageKey: string, draft: ThreadDraft): void {
  if (typeof window === "undefined") return;
  try {
    if (draft.text) {
      window.localStorage.setItem(storageKey, JSON.stringify(draft));
    } else {
      window.localStorage.removeItem(storageKey);
    }
  } catch {}
}
