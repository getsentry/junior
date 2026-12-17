import {
  $getRoot,
  $isElementNode,
  $isTextNode,
  mergeRegister,
  type LexicalEditor,
} from "lexical";
import { useEffect, useMemo, useState } from "react";

import { useSkillsData } from "../../api";
import { findProseSkillReferences } from "../skillReferences";

const HIGHLIGHT_NAME = "skill-reference";

export function useSkillReferenceHighlights(editor: LexicalEditor): void {
  const [referenced, setReferenced] = useState(false);
  const skills = useSkillsData({ enabled: referenced }).data;
  const installed = useMemo(
    () => (skills ? new Set(skills.map((skill) => skill.name)) : undefined),
    [skills],
  );

  useEffect(() => {
    if (typeof CSS === "undefined" || !("highlights" in CSS)) return;
    const highlight = sharedHighlight();
    let painted: Range[] = [];

    const paint = () => {
      for (const range of painted) highlight.delete(range);
      const found = editor.getEditorState().read($proseSkillReferences);
      if (found.length) setReferenced(true);
      painted = installed
        ? found.flatMap(({ name, nodeKey, start, end }) => {
            const text = editor.getElementByKey(nodeKey)?.firstChild;
            if (!installed.has(name) || !(text instanceof Text)) return [];
            const range = document.createRange();
            range.setStart(text, start);
            range.setEnd(text, end);
            return [range];
          })
        : [];
      for (const range of painted) highlight.add(range);
    };

    paint();
    return mergeRegister(
      editor.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
        if (dirtyElements.size > 0 || dirtyLeaves.size > 0) paint();
      }),
      () => {
        for (const range of painted) highlight.delete(range);
      },
    );
  }, [editor, installed]);
}

function sharedHighlight(): Highlight {
  const existing = CSS.highlights.get(HIGHLIGHT_NAME);
  if (existing) return existing;
  const highlight = new Highlight();
  CSS.highlights.set(HIGHLIGHT_NAME, highlight);
  return highlight;
}

type NodeSkillReference = {
  name: string;
  nodeKey: string;
  start: number;
  end: number;
};

function $proseSkillReferences(): NodeSkillReference[] {
  const references = findProseSkillReferences($getRoot().getTextContent());
  if (!references.length) return [];
  const nodes: { key: string; start: number; end: number }[] = [];
  let offset = 0;
  const paragraph = $getRoot().getFirstChild();
  for (const node of $isElementNode(paragraph) ? paragraph.getChildren() : []) {
    const size = node.getTextContentSize();
    if ($isTextNode(node)) {
      nodes.push({ key: node.getKey(), start: offset, end: offset + size });
    }
    offset += size;
  }
  return references.flatMap((reference) => {
    const node = nodes.find(
      ({ start, end }) => start <= reference.start && reference.end <= end,
    );
    return node
      ? [
          {
            name: reference.name,
            nodeKey: node.key,
            start: reference.start - node.start,
            end: reference.end - node.start,
          },
        ]
      : [];
  });
}
