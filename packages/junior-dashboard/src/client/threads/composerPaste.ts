import { useRef } from "react";

import { composerFilesFit } from "./ComposerFiles";

type ComposerPasteInput = {
  addFiles(files: File[]): void;
  draftLength(): number;
  files(): readonly File[];
  locked: boolean;
  maxLength: number;
  removeFile(file: File): void;
};

/**
 * Paste handling of the composer. Pasted files go in as files, and so does
 * text that is long or does not fit the draft. Backspace right after a text
 * paste went in as a file puts the text back, when it fits the draft.
 */
export function useComposerPaste(input: ComposerPasteInput) {
  // The last text paste that went in as a file, until the draft changes.
  const folded = useRef<{ file: File; text: string } | undefined>(undefined);
  // True when the text fits the draft in place of the selected text.
  const fitsDraft = (text: string, selectedLength: number) =>
    input.draftLength() - selectedLength + text.length <= input.maxLength;

  return {
    /** Forget the last text paste, because the draft changed. */
    closeUnfold: () => {
      folded.current = undefined;
    },
    /**
     * Take a paste that goes in as files. When no file fits, text that fits
     * stays text. True when the paste went in as files.
     */
    takePaste: (data: DataTransfer, selectedLength: number) => {
      if (input.locked) return false;
      folded.current = undefined;
      const pasted = Array.from(data.files);
      if (!pasted.length) {
        const text = data.getData("text/plain");
        const fits = fitsDraft(text, selectedLength);
        if (fits && !isLongPaste(text)) return false;
        const file = pastedTextFile(text, input.files());
        if (fits && !composerFilesFit([...input.files(), file])) return false;
        pasted.push(file);
        folded.current = { file, text };
      }
      input.addFiles(pasted);
      return true;
    },
    /**
     * On Backspace right after a text paste went in as a file, take the
     * file out and return its text to put in place of the selection.
     */
    unfoldPaste: (selectedLength: number) => {
      const last = folded.current;
      folded.current = undefined;
      if (
        input.locked ||
        !last ||
        !input.files().includes(last.file) ||
        !fitsDraft(last.text, selectedLength)
      ) {
        return undefined;
      }
      input.removeFile(last.file);
      return last.text;
    },
  };
}

/** Length of the selected text in a text box. */
export function selectedTextLength(field: HTMLTextAreaElement): number {
  return field.selectionEnd - field.selectionStart;
}

function isLongPaste(text: string): boolean {
  return text.length >= 2_500 || text.split("\n").length >= 10;
}

// A name that no attached file has.
function pastedTextFile(text: string, files: readonly File[]): File {
  const names = new Set(files.map((file) => file.name));
  let name = "pasted-text.txt";
  for (let count = 2; names.has(name); count++) {
    name = `pasted-text-${count}.txt`;
  }
  return new File([text], name, { type: "text/plain" });
}
