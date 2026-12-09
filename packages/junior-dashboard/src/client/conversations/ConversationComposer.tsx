import {
  COMPOSER_FILE_LIMIT,
  ComposerFiles,
  composerFilesFit,
  isLongPaste,
  pastedTextFile,
} from "./ComposerFiles";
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
import { StableLabel } from "../components/ui/stable-label";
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
import {
  ComposerConversationContext,
  type ComposerConversation,
} from "./ComposerMention";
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
import { getDashboardAgentName } from "../agentName";

const DRAFT_MAX_LENGTH = 32_000;

type ComposerEditorModule = typeof import("./composer-editor/ComposerEditor");
type ComposerEditorLoad = { module: ComposerEditorModule } | { failed: true };

// A retry imports the chunk by URL, which the compiler cannot type.
function isComposerEditorModule(value: unknown): value is ComposerEditorModule {
  return (
    typeof value === "object" &&
    value !== null &&
    "default" in value &&
    typeof value.default === "function"
  );
}

// Browsers keep a failed module import, so an import of the same URL fails
// again at once. A query on the chunk URL makes a new module.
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
// Lexical is large, so the editor is not in the first page load. Start to
// load it at once, so a reader who goes offline later still has it.
const composerEditorLoad = loadComposerEditor();

// A chunk error while online is often brief, so the load tries again.
const EDITOR_RETRY_MS = 10_000;
const DRAFT_STORAGE_PREFIX = "junior:dashboard:conversation-draft:";
// Keep keystrokes off the storage path. Mobile Safari pays for every write.
const DRAFT_STORAGE_DEBOUNCE_MS = 250;
// Touch keyboards have no Shift+Enter, so Return adds a line there and the
// send button sends.
const TOUCH_KEYBOARD_QUERY = "(pointer: coarse)";

function subscribeToTouchKeyboard(onChange: () => void) {
  const media = window.matchMedia(TOUCH_KEYBOARD_QUERY);
  media.addEventListener("change", onChange);
  return () => media.removeEventListener("change", onChange);
}

/** True when the device types on a touch keyboard. */
export function touchKeyboardMatches() {
  return window.matchMedia(TOUCH_KEYBOARD_QUERY).matches;
}

type ConversationDraft = {
  /** File bytes are not restored from localStorage; do not reuse their send key. */
  hasFiles?: boolean;
  /** Key issued for `lastSubmittedText`. Reused while the next send matches it. */
  idempotencyKey: string;
  /** Trimmed text the current idempotency key was issued for. */
  lastSubmittedText: string;
  /** People mentioned in `text`, so a restored draft shows their names. */
  people?: MentionablePerson[] | undefined;
  /** References in `text`, so a restored draft shows their kind and state. */
  references?: ComposerReference[] | undefined;
  text: string;
};

type ConversationAttempt = {
  files?: File[] | undefined;
  idempotencyKey: string;
  lastSubmittedText: string;
};

/** Reuse a send key only while its text and file selection stay unchanged. */
export function conversationAttemptForSubmit(
  current: ConversationAttempt,
  text: string,
  files?: File[],
): ConversationAttempt {
  if (text === current.lastSubmittedText && files === current.files)
    return current;
  return {
    idempotencyKey: crypto.randomUUID(),
    lastSubmittedText: text,
    files,
  };
}

/** Imperative composer actions for the reply footer and the create view. */
export type ConversationComposerHandle = {
  /** Add text as a new paragraph after the draft, with the cursor below it. */
  appendText(text: string): void;
  /** True when the draft has room for these files right now. */
  canRestoreFiles(files: readonly File[]): boolean;
  /** Put the cursor in the draft. */
  focus(): void;
  /** Put queued text and files ahead of the draft. Queued files win. */
  restoreMessage(message: { files?: File[]; text: string }): void;
};

type ConversationComposerProps = {
  disabled?: boolean;
  draftId: string;
  error?: string | undefined;
  /**
   * Optional chrome to the left of the send row (create-mode visibility,
   * tools, etc). Presence also forces a stacked form so accessories are not
   * crushed beside the mobile send button.
   */
  footerStart?: ReactNode;
  /** Text only, for a narrow panel: no files, no key hint, icon-only send. */
  compact?: boolean;
  /** The Conversation that this composer writes to, if it exists yet. */
  conversation?: ComposerConversation | undefined;
  label: string;
  placeholder?: string | undefined;
  /**
   * Keep the draft in place and locked until `onSubmit` resolves, then clear
   * it. Use it when no mailbox outbox shows the send (new Conversation, Quick
   * question): the text leaves the composer when it shows somewhere else. A
   * failure keeps the draft and its send key for a retry.
   */
  holdDraftUntilAccept?: boolean;
  /** Lets the parent put a message taken out of the queue back in the draft. */
  ref?: Ref<ConversationComposerHandle>;
  submitLabel: string;
  /**
   * Return a promise to run before a send, such as a question to the reader.
   * The draft stays when it resolves false. Return undefined to send at
   * once.
   */
  beforeSubmit?: () => Promise<boolean> | undefined;
  onFocus?: () => void;
  onSubmit(
    message: string,
    idempotencyKey: string,
    files?: File[],
  ): Promise<void>;
  onSubmitStart?: () => void;
  /**
   * Stop the active Turn. Present only while a Turn can be stopped. Resolves
   * with queued text that the stop removed, which returns to the draft.
   */
  onStop?: (() => Promise<string | undefined>) | undefined;
  stopPending?: boolean;
};

/** Render the dashboard message composer for a new or existing conversation. */
export const ConversationComposer = memo(function ConversationComposer(
  props: ConversationComposerProps,
) {
  const storageKey = draftStorageKey(props.draftId);
  const [initialDraft] = useState<ConversationDraft>(() =>
    readStoredDraft(storageKey),
  );
  const [holdPending, setHoldPending] = useState(false);
  const [canSend, setCanSend] = useState(() =>
    Boolean(initialDraft.text.trim()),
  );
  const [files, setFiles] = useState<File[]>([]);
  const filesRef = useRef(files);
  // The last text paste that went in as a file, until the draft changes.
  const foldedPasteRef = useRef<{ file: File; text: string } | undefined>(
    undefined,
  );
  const [fileError, setFileError] = useState<string>();
  const [dragging, setDragging] = useState(false);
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
  // A textarea stands in until the editor loads, and when it cannot load.
  const [Editor, setEditor] = useState<typeof ComposerEditor>();
  const [editorLoadAttempt, setEditorLoadAttempt] = useState(0);
  const editorRef = useRef<ComposerEditorHandle>(null);
  const editorElementRef = useRef<HTMLDivElement>(null);
  // Takes text while the editor loads.
  const standInRef = useRef<HTMLTextAreaElement>(null);
  useSwipeDownToBlur(editorElementRef);
  useSwipeDownToBlur(standInRef);
  // A restored draft opens the stand-in at its full height.
  useLayoutEffect(() => {
    if (standInRef.current) fitToText(standInRef.current);
  }, [Editor]);
  const draftRef = useRef(initialDraft);
  const peopleRef = useRef(
    new Map(initialDraft.people?.map((person) => [person.slackUserId, person])),
  );
  // Keyed by message text, which is what a reference read back has.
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
  // Source of truth for the in-flight attempt. React state alone is too late for
  // a second Enter before the parent pending flag flips.
  const attemptRef = useRef<ConversationAttempt>({
    idempotencyKey: initialDraft.idempotencyKey,
    lastSubmittedText: initialDraft.lastSubmittedText,
  });
  // Blocks same-tick double fire. A held draft also blocks until settle.
  const submittingRef = useRef(false);
  // Blocks a second send while `beforeSubmit` runs.
  const confirmingRef = useRef(false);
  const stoppingRef = useRef(false);
  const sendLocked = Boolean(props.disabled) || holdPending;

  // Flush the latest draft if the reader leaves before the debounce lands.
  useEffect(() => {
    return () => {
      if (storageTimerRef.current !== undefined) {
        window.clearTimeout(storageTimerRef.current);
      }
      storeDraft(storageKey, draftRef.current);
    };
  }, [storageKey]);

  // A failed load tries again after a pause, and when the dashboard is
  // online again.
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
    const next = [...filesRef.current, ...added];
    if (composerFilesFit(next)) {
      replaceFiles(next);
      setFileError(undefined);
    } else {
      setFileError(`Attach ${COMPOSER_FILE_LIMIT}. Files cannot be empty.`);
    }
    focusField();
  };

  // True when the text fits the draft in place of the selected text.
  const fitsDraft = (text: string, selectedLength: number) =>
    draftRef.current.text.length - selectedLength + text.length <=
    DRAFT_MAX_LENGTH;

  // Pasted files go in as files, and so does text that is long or does
  // not fit the draft. When no file fits, text that fits stays text. True
  // when the paste went in as files.
  const takePaste = (data: DataTransfer, selectedLength: number) => {
    if (sendLocked) return false;
    foldedPasteRef.current = undefined;
    const pasted = Array.from(data.files);
    if (!pasted.length) {
      const text = data.getData("text/plain");
      const fits = fitsDraft(text, selectedLength);
      if (fits && !isLongPaste(text)) return false;
      const file = pastedTextFile(text, filesRef.current);
      if (fits && !composerFilesFit([...filesRef.current, file])) {
        return false;
      }
      pasted.push(file);
      foldedPasteRef.current = { file, text };
    }
    addFiles(pasted);
    return true;
  };

  // Backspace right after a text paste went in as a file takes the file
  // out and returns its text, to put at the caret, when it fits the draft.
  const unfoldPaste = (selectedLength: number) => {
    const folded = foldedPasteRef.current;
    foldedPasteRef.current = undefined;
    if (
      sendLocked ||
      !folded ||
      !filesRef.current.includes(folded.file) ||
      !fitsDraft(folded.text, selectedLength)
    ) {
      return undefined;
    }
    replaceFiles(filesRef.current.filter((file) => file !== folded.file));
    setFileError(undefined);
    return folded.text;
  };

  const focusField = () => {
    if (editorRef.current) editorRef.current.focus();
    else standInRef.current?.focus({ preventScroll: true });
  };

  // Show the text in the editor, or in the stand-in while it loads.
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
    foldedPasteRef.current = undefined;
    draftRef.current = { ...current, ...draftChips(text), text };
    updateCanSend(text);
    scheduleDraftStorage();
  };

  const replaceMessage = (draft: ConversationDraft, caretAtEnd = false) => {
    foldedPasteRef.current = undefined;
    draftRef.current = { ...draft, ...draftChips(draft.text) };
    writeField(draft.text, caretAtEnd);
    updateCanSend(draft.text);
  };

  const canSubmit = () =>
    Boolean(draftRef.current.text.trim() || filesRef.current.length) &&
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
    if (!text && !submittedFiles.length) return;

    const attempt = conversationAttemptForSubmit(
      attemptRef.current,
      text,
      submittedFiles.length ? submittedFiles : undefined,
    );
    attemptRef.current = attempt;
    const send = () =>
      props.onSubmit(
        text,
        attempt.idempotencyKey,
        submittedFiles.length ? submittedFiles : undefined,
      );
    const clear = () => {
      const nextAttempt = emptyDraft();
      const clearedDraft: ConversationDraft = { ...nextAttempt, text: "" };
      replaceMessage(clearedDraft);
      replaceFiles([]);
      setFileError(undefined);
      storeDraft(storageKey, clearedDraft);
      attemptRef.current = nextAttempt;
    };
    submittingRef.current = true;
    props.onSubmitStart?.();

    if (props.holdDraftUntilAccept) {
      // Save the send key with the draft, so a retry after a reload reuses it.
      const heldDraft: ConversationDraft = {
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
        // The parent shows the error. The draft stays for a retry, with
        // focus, so Enter sends it again.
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

    // Clear at once so the reader can compose the next message. The parent
    // keeps a failed send in the mailbox outbox for retry.
    clear();
    focusField();
    queueMicrotask(() => {
      submittingRef.current = false;
    });
    await send().catch(() => {});
  };

  // Put queued text back ahead of anything the reader already typed.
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
      // The parent owns the stop error message.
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
      // The blank line ends a Markdown block, so the next words start anew.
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
      // A file-only message has no text to put ahead of the draft.
      if (message.text.trim()) prependDraftText(message.text);
      const restoredFiles = message.files ?? [];
      if (restoredFiles.length) {
        // The queued files already left the queue, so they win. A draft
        // file added during the cancel stays only while it still fits.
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
  // Padding and type, which the editor's placeholder shares.
  const textClass = cn(
    "px-3 py-3 font-sans text-base leading-relaxed text-dashboard-text",
    props.compact ? "md:text-sm" : "md:px-4",
    replyLayout && "md:py-2 md:tall:py-3",
  );
  // Chat is technical: ids, paths, code. Suppress browser IME assist that
  // fights identifiers, unless the user turns autocorrect on in settings.
  // Android Chrome maps `autocomplete="off"` to TYPE_TEXT_FLAG_NO_SUGGESTIONS,
  // which also turns off keyboard autocorrect, so leave it out when
  // autocorrect is on.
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
          const text = unfoldPaste(selectedLength(field));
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
          !takePaste(event.clipboardData, selectedLength(event.currentTarget))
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
      {props.error || fileError ? (
        <div
          aria-live="polite"
          className="min-w-0 font-sans text-xs leading-relaxed text-rose-300"
        >
          {fileError ?? props.error}
        </div>
      ) : null}
      <form
        className={cn(
          // Accessory chrome needs a full footer row. Side-by-side mobile is
          // only for the bare reply dock.
          props.footerStart
            ? "block overflow-hidden focus-within:border-dashboard-focus/45 focus-within:ring-1 focus-within:ring-dashboard-focus/25"
            : "grid grid-cols-[minmax(0,1fr)_auto] items-end overflow-hidden focus-within:border-dashboard-accent/35 focus-within:ring-1 focus-within:ring-dashboard-focus/35",
          // A compact form has only the send button: keep it beside the text.
          replyLayout && "md:block",
          dashboardComposerSurfaceClass,
          dragging && "ring-2 ring-dashboard-focus",
        )}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          // Always cancel a file drop, or the browser opens the file.
          event.preventDefault();
          if (props.compact) {
            event.dataTransfer.dropEffect = "none";
            return;
          }
          event.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null))
            setDragging(false);
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          if (props.compact) return;
          setDragging(false);
          addFiles(Array.from(event.dataTransfer.files));
        }}
        onSubmit={submit}
      >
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
            className="col-span-full px-3 pt-2 text-sm text-dashboard-text-muted"
          >
            Drop files here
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
        <ComposerConversationContext.Provider value={props.conversation}>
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
        </ComposerConversationContext.Provider>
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
                <Square aria-hidden="true" fill="currentColor" size={12} />
                <span className="hidden md:inline">
                  <StableLabel align="start" labels={["Stopping…", "Stop"]}>
                    {props.stopPending ? "Stopping…" : "Stop"}
                  </StableLabel>
                </span>
              </Button>
            ) : null}
            <Button
              aria-label={sendLocked ? "Sending message" : props.submitLabel}
              className={cn(
                "disabled:!border-transparent disabled:!bg-dashboard-fill-hover disabled:!text-dashboard-text-muted disabled:!opacity-100",
                props.compact && "w-9 px-0",
              )}
              disabled={(!canSend && !files.length) || !online || sendLocked}
              variant="default"
              type="submit"
            >
              <Send aria-hidden="true" size={14} />
              {props.compact ? null : (
                <span className="hidden md:inline">
                  <StableLabel
                    align="start"
                    labels={["Sending…", props.submitLabel]}
                  >
                    {sendLocked ? "Sending…" : props.submitLabel}
                  </StableLabel>
                </span>
              )}
            </Button>
          </div>
        </div>
      </form>
    </div>
  );
});

/** The known people and references in the text, once each. */
function chipsIn(
  text: string,
  people: ReadonlyMap<string, MentionablePerson>,
  references: ReadonlyMap<string, ComposerReference>,
): Pick<ConversationDraft, "people" | "references"> {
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

function emptyDraft(): ConversationDraft {
  return {
    idempotencyKey: crypto.randomUUID(),
    lastSubmittedText: "",
    text: "",
  };
}

function selectedLength(textarea: HTMLTextAreaElement): number {
  return textarea.selectionEnd - textarea.selectionStart;
}

/** Fit the stand-in to its text. CSS `max-height` sets the scroll limit. */
function fitToText(textarea: HTMLTextAreaElement): void {
  // Measure from auto height so the box can also shrink after deletes.
  textarea.style.height = "auto";
  textarea.style.height = `${textarea.scrollHeight}px`;
}

function readStoredDraft(storageKey: string): ConversationDraft {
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
          : // Older drafts only stored text + key. Bind the key to that text so
            // a retry after reload still reuses it.
            text.trim();
      return {
        // Drafts saved before web files were named `hasImages`.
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
  } catch {
    // Storage can be unavailable in private browsing or contain stale data.
  }
  return emptyDraft();
}

function draftStorageKey(draftId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${encodeURIComponent(draftId)}`;
}

function withPrependedText(
  draft: ConversationDraft,
  text: string,
): ConversationDraft {
  return {
    ...draft,
    text: draft.text.trim() ? `${text}\n${draft.text}` : text,
  };
}

/**
 * Put queued text ahead of the saved draft when the composer is not mounted.
 * The composer reads the saved draft the next time it opens.
 */
export function restoreStoredDraftText(draftId: string, text: string): void {
  if (!text.trim()) return;
  const storageKey = draftStorageKey(draftId);
  storeDraft(storageKey, withPrependedText(readStoredDraft(storageKey), text));
}

/**
 * Remove the saved draft text of a composer that is gone, to move it to
 * another composer.
 */
export function takeStoredDraftText(draftId: string): string {
  const storageKey = draftStorageKey(draftId);
  const { text } = readStoredDraft(storageKey);
  storeDraft(storageKey, { ...emptyDraft(), text: "" });
  return text;
}

function storeDraft(storageKey: string, draft: ConversationDraft): void {
  if (typeof window === "undefined") return;
  try {
    if (draft.text) {
      window.localStorage.setItem(storageKey, JSON.stringify(draft));
    } else {
      window.localStorage.removeItem(storageKey);
    }
  } catch {
    // Keep the in-memory composer usable when storage is unavailable.
  }
}
