import {
  $createLineBreakNode,
  $createParagraphNode,
  $createTabNode,
  $createTextNode,
  $getRoot,
  type LexicalNode,
} from "lexical";

import { mentionText } from "../composerMentionToken";
import {
  referenceText,
  type ComposerReference,
  type ComposerTextPart,
} from "../composerReferences";
import {
  $createComposerMentionNode,
  type ComposerMentionPerson,
} from "./ComposerMentionNode";
import { $createComposerReferenceNode } from "./ComposerReferenceNode";

export type ComposerLookup = {
  origin: string;
  person(slackUserId: string): ComposerMentionPerson | undefined;
  reference(text: string): ComposerReference | undefined;
};

export function $readComposerText(): string {
  return $getRoot().getTextContent();
}

export function $writeComposerText(text: string): void {
  const root = $getRoot();
  root.clear();
  const paragraph = $createParagraphNode();
  for (const { node } of plainTextNodes(text)) paragraph.append(node);
  root.append(paragraph);
}

type ComposerPiece = { node: LexicalNode; length: number };

export function $composerPieces(
  parts: ComposerTextPart[],
  lookup: ComposerLookup,
): ComposerPiece[] {
  return parts.flatMap((part): ComposerPiece[] => {
    if ("text" in part) return plainTextNodes(part.text);
    if ("slackUserId" in part) {
      return [
        {
          node: $createComposerMentionNode(
            lookup.person(part.slackUserId) ?? {
              slackUserId: part.slackUserId,
            },
          ),
          length: mentionText(part.slackUserId).length,
        },
      ];
    }
    const text = referenceText(part.reference);
    return [
      {
        node: $createComposerReferenceNode(
          lookup.reference(text) ?? part.reference,
        ),
        length: text.length,
      },
    ];
  });
}

function plainTextNodes(text: string): ComposerPiece[] {
  return text
    .split(/(\n|\t)/)
    .filter(Boolean)
    .map((piece) => ({
      node:
        piece === "\n"
          ? $createLineBreakNode()
          : piece === "\t"
            ? $createTabNode()
            : $createTextNode(piece),
      length: piece.length,
    }));
}
