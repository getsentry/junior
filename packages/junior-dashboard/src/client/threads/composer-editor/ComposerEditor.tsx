import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import {
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  CLEAR_HISTORY_COMMAND,
  COMMAND_PRIORITY_HIGH,
  COMMAND_PRIORITY_NORMAL,
  DROP_COMMAND,
  HISTORIC_TAG,
  BLUR_COMMAND,
  COMMAND_PRIORITY_LOW,
  FOCUS_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  mergeRegister,
  PASTE_COMMAND,
  RootNode,
  SKIP_SCROLL_INTO_VIEW_TAG,
} from "lexical";
import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type Ref,
} from "react";

import { cn } from "../../styles";
import { ComposerHashMenu } from "../ComposerHashMenu";
import type { ComposerInsertion } from "../ComposerMenu";
import { ComposerMentionMenu } from "../ComposerMentionMenu";
import { ComposerSkillMenu } from "../ComposerSkillMenu";
import { mentionTokenAt } from "../composerMentionToken";
import { hashTokenAt } from "../composerReferences";
import { skillTokenAt, slashSkillTokenAt } from "../skillReferences";
import { ComposerMarkerNode } from "./ComposerMarkerNode";
import { ComposerMentionNode } from "./ComposerMentionNode";
import { ComposerReferenceNode } from "./ComposerReferenceNode";
import {
  $readComposerText,
  $writeComposerText,
  type ComposerLookup,
} from "./composerEditorText";
import {
  $enterInMarkdownBlock,
  $styleComposerDraft,
  placeCaretOutsideHiddenMarkers,
  syncComposerMarkers,
} from "./composerLiveMarkdown";
import { useLexicalTypeahead } from "./useLexicalTypeahead";
import { useSkillReferenceHighlights } from "./useSkillReferenceHighlights";

export type ComposerEditorHandle = {
  focus(): void;
  setText(text: string, options?: { caretAtEnd?: boolean }): void;
};

type ComposerEditorProps = {
  autocorrect: boolean;
  className: string;
  editable: boolean;
  elementRef: Ref<HTMLDivElement>;
  enterKeyHint: "enter" | "send";
  enterSends: boolean;
  label: string;
  liveMarkdown: boolean;
  lookup: ComposerLookup;
  maxLength: number;
  onChange(text: string): void;
  onEnter(): void;
  onFocus?: (() => void) | undefined;
  onChip(insertion: Exclude<ComposerInsertion, { text: string }>): void;
  onPaste?:
    | ((data: DataTransfer, selectedLength: number) => boolean)
    | undefined;
  onUnfoldPaste(selectedLength: number): string | undefined;
  placeholder: string;
  placeholderClassName: string;
  readText(): string;
  ref: Ref<ComposerEditorHandle>;
  standInFocused(): boolean;
};

export default function ComposerEditor(props: ComposerEditorProps) {
  const initialText = useRef(props.readText());
  const takeFocus = useRef(props.standInFocused());
  const { lookup } = props;
  return (
    <LexicalComposer
      initialConfig={{
        editable: props.editable,
        editorState: () => {
          $writeComposerText(initialText.current);
          $styleComposerDraft(lookup, props.liveMarkdown);
        },
        namespace: "junior-composer",
        nodes: [ComposerMarkerNode, ComposerMentionNode, ComposerReferenceNode],
        onError: (error) => {
          throw error;
        },
        theme: COMPOSER_THEME,
      }}
    >
      <div className="relative min-w-0">
        <PlainTextPlugin
          contentEditable={
            <ContentEditable
              aria-autocomplete="list"
              aria-disabled={props.editable ? undefined : true}
              aria-label={props.label}
              aria-multiline
              aria-placeholder={props.placeholder}
              autoCapitalize={props.autocorrect ? "sentences" : "off"}
              autoComplete={props.autocorrect ? undefined : "off"}
              autoCorrect={props.autocorrect ? "on" : "off"}
              className={cn(props.className, props.placeholderClassName)}
              enterKeyHint={props.enterKeyHint}
              inputMode="text"
              onFocus={props.onFocus}
              placeholder={
                <div
                  aria-hidden="true"
                  className={cn(
                    "pointer-events-none absolute inset-x-0 top-0 truncate select-none",
                    props.placeholderClassName,
                    "text-dashboard-text-faint",
                  )}
                >
                  {props.placeholder}
                </div>
              }
              ref={props.elementRef}
              spellCheck={props.autocorrect}
            />
          }
          ErrorBoundary={LexicalErrorBoundary}
        />
      </div>
      <HistoryPlugin />
      <ComposerBehavior
        {...props}
        initialText={initialText.current}
        takeFocus={takeFocus.current}
      />
    </LexicalComposer>
  );
}

function ComposerBehavior(
  props: ComposerEditorProps & { initialText: string; takeFocus: boolean },
) {
  const [editor] = useLexicalComposerContext();
  const callbacks = useRef(props);
  callbacks.current = props;
  const skill = useLexicalTypeahead(editor, skillTokenAt);
  const slashSkill = useLexicalTypeahead(editor, slashSkillTokenAt);
  const onChip = (insertion: ComposerInsertion) => {
    if (!("text" in insertion)) callbacks.current.onChip(insertion);
  };
  const mention = useLexicalTypeahead(editor, mentionTokenAt, onChip);
  const hash = useLexicalTypeahead(editor, hashTokenAt, onChip);
  useSkillReferenceHighlights(editor);

  const setText = (text: string, caretAtEnd: boolean) => {
    editor.update(
      () => {
        $writeComposerText(text);
        if (caretAtEnd) $getRoot().selectEnd();
        else $setSelection(null);
      },
      { discrete: true, tag: [HISTORIC_TAG, SKIP_SCROLL_INTO_VIEW_TAG] },
    );
    editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
  };
  const focus = (atEnd = false) => {
    const root = editor.getRootElement();
    if (!root) return;
    root.focus({ preventScroll: true });
    editor.update(
      () => {
        const selection = $getSelection();
        if (selection && !atEnd) $setSelection(selection.clone());
        else $getRoot().selectEnd();
      },
      { discrete: true, tag: SKIP_SCROLL_INTO_VIEW_TAG },
    );
  };

  useImperativeHandle(props.ref, () => ({
    focus: () => focus(),
    setText: (text, options) => {
      setText(text, Boolean(options?.caretAtEnd));
      if (!options?.caretAtEnd) return;
      const root = editor.getRootElement();
      root?.focus({ preventScroll: true });
      if (root) root.scrollTop = root.scrollHeight;
    },
  }));

  useLayoutEffect(() => {
    const latest = callbacks.current.readText();
    if (latest !== props.initialText) setText(latest, false);
    if (callbacks.current.takeFocus) focus(true);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- Mount only.
  }, []);

  useEffect(() => editor.setEditable(props.editable), [editor, props.editable]);

  useEffect(
    () =>
      editor.update(() =>
        $styleComposerDraft(callbacks.current.lookup, props.liveMarkdown),
      ),
    [editor, props.liveMarkdown],
  );

  useEffect(() => {
    let pointerPlaced = false;
    const onPointerDown = () => {
      pointerPlaced = true;
    };
    return mergeRegister(
      editor.registerUpdateListener(
        ({ dirtyElements, dirtyLeaves, editorState, prevEditorState }) => {
          if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return;
          const text = editorState.read($readComposerText);
          if (text.length > callbacks.current.maxLength) {
            editor.setEditorState(prevEditorState, { tag: HISTORIC_TAG });
            return;
          }
          callbacks.current.onChange(text);
        },
      ),
      editor.registerNodeTransform(RootNode, () => {
        if (!editor.isComposing()) {
          const { liveMarkdown, lookup } = callbacks.current;
          $styleComposerDraft(lookup, liveMarkdown);
        }
      }),
      editor.registerUpdateListener(() => {
        if (!callbacks.current.liveMarkdown) return;
        if (!pointerPlaced) placeCaretOutsideHiddenMarkers(editor);
        syncComposerMarkers(editor);
      }),
      editor.registerRootListener((root) => {
        root?.addEventListener("pointerdown", onPointerDown);
        return () => root?.removeEventListener("pointerdown", onPointerDown);
      }),
      editor.registerCommand(
        KEY_DOWN_COMMAND,
        () => {
          pointerPlaced = false;
          return false;
        },
        COMMAND_PRIORITY_LOW,
      ),
      editor.registerCommand(
        FOCUS_COMMAND,
        () => {
          if (callbacks.current.liveMarkdown) syncComposerMarkers(editor);
          return false;
        },
        COMMAND_PRIORITY_LOW,
      ),
      editor.registerCommand(
        BLUR_COMMAND,
        () => {
          requestAnimationFrame(() => {
            if (callbacks.current.liveMarkdown) syncComposerMarkers(editor);
          });
          return false;
        },
        COMMAND_PRIORITY_LOW,
      ),
      editor.registerCommand(
        KEY_ENTER_COMMAND,
        (event) => {
          if (event?.isComposing) return false;
          if (
            callbacks.current.liveMarkdown &&
            !(event?.altKey || event?.ctrlKey || event?.metaKey) &&
            $enterInMarkdownBlock()
          ) {
            event?.preventDefault();
            return true;
          }
          if (!callbacks.current.enterSends || !event || event.shiftKey) {
            return false;
          }
          event.preventDefault();
          callbacks.current.onEnter();
          return true;
        },
        COMMAND_PRIORITY_NORMAL,
      ),
      editor.registerCommand(
        PASTE_COMMAND,
        (event) => {
          const data =
            event instanceof ClipboardEvent ? event.clipboardData : null;
          if (!data || !callbacks.current.onPaste?.(data, $selectedLength())) {
            return false;
          }
          event.preventDefault();
          return true;
        },
        COMMAND_PRIORITY_HIGH,
      ),
      editor.registerCommand(
        KEY_BACKSPACE_COMMAND,
        (event) => {
          if (event.isComposing) return false;
          const text = callbacks.current.onUnfoldPaste($selectedLength());
          if (text === undefined) return false;
          event.preventDefault();
          const selection = $getSelection();
          ($isRangeSelection(selection)
            ? selection
            : $getRoot().selectEnd()
          ).insertRawText(text);
          return true;
        },
        COMMAND_PRIORITY_HIGH,
      ),
      editor.registerCommand(
        DROP_COMMAND,
        (event) => Boolean(event.dataTransfer?.types.includes("Files")),
        COMMAND_PRIORITY_HIGH,
      ),
    );
  }, [editor]);

  return (
    <>
      <ComposerSkillMenu typeahead={skill} />
      <ComposerSkillMenu typeahead={slashSkill} />
      <ComposerMentionMenu typeahead={mention} />
      <ComposerHashMenu typeahead={hash} />
    </>
  );
}

const COMPOSER_THEME = {
  paragraph: "m-0",
  text: {
    bold: "font-semibold",
    code: "rounded-[0.25rem] bg-dashboard-fill-strong px-1 py-0.5 font-mono text-[0.9em]",
    italic: "italic",
    strikethrough: "line-through",
    underline: "text-dashboard-accent-text underline underline-offset-2",
  },
};

function $selectedLength(): number {
  return $getSelection()?.getTextContent().length ?? 0;
}
