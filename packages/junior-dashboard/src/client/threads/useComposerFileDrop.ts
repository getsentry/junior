import { useEffect, useRef, useState, type RefObject } from "react";

function hasFiles(event: DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") ?? false;
}

function refuseStrayDrop(event: DragEvent) {
  if (!hasFiles(event) || event.defaultPrevented) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "none";
}

export function useComposerFileDrop(
  formRef: RefObject<HTMLFormElement | null>,
  options: {
    disabled: boolean;
    locked: boolean;
    onDrop(files: File[]): void;
  },
): boolean {
  const [dragging, setDragging] = useState(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const claimsPane = !options.disabled;

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;
    const zone =
      (claimsPane && form.closest<HTMLElement>("[data-file-drop-zone]")) ||
      form;
    const accepts = () =>
      !optionsRef.current.disabled && !optionsRef.current.locked;
    let depth = 0;
    const enter = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth += 1;
      setDragging(accepts());
    };
    const over = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      const takes = accepts();
      if (event.dataTransfer)
        event.dataTransfer.dropEffect = takes ? "copy" : "none";
      setDragging(takes);
    };
    const leave = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      depth = 0;
      setDragging(false);
      if (!accepts()) return;
      optionsRef.current.onDrop(Array.from(event.dataTransfer?.files ?? []));
    };
    zone.addEventListener("dragenter", enter);
    zone.addEventListener("dragover", over);
    zone.addEventListener("dragleave", leave);
    zone.addEventListener("drop", drop);
    window.addEventListener("dragover", refuseStrayDrop);
    window.addEventListener("drop", refuseStrayDrop);
    return () => {
      zone.removeEventListener("dragenter", enter);
      zone.removeEventListener("dragover", over);
      zone.removeEventListener("dragleave", leave);
      zone.removeEventListener("drop", drop);
      window.removeEventListener("dragover", refuseStrayDrop);
      window.removeEventListener("drop", refuseStrayDrop);
      setDragging(false);
    };
  }, [formRef, claimsPane]);

  return dragging;
}
