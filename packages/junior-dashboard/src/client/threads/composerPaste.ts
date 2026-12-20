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

export function useComposerPaste(input: ComposerPasteInput) {
  const folded = useRef<{ file: File; text: string } | undefined>(undefined);
  const fitsDraft = (text: string, selectedLength: number) =>
    input.draftLength() - selectedLength + text.length <= input.maxLength;

  return {
    closeUnfold: () => {
      folded.current = undefined;
    },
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

export function selectedTextLength(field: HTMLTextAreaElement): number {
  return field.selectionEnd - field.selectionStart;
}

function isLongPaste(text: string): boolean {
  return text.length >= 2_500 || text.split("\n").length >= 10;
}

function pastedTextFile(text: string, files: readonly File[]): File {
  const names = new Set(files.map((file) => file.name));
  let name = "pasted-text.txt";
  for (let count = 2; names.has(name); count++) {
    name = `pasted-text-${count}.txt`;
  }
  return new File([text], name, { type: "text/plain" });
}
