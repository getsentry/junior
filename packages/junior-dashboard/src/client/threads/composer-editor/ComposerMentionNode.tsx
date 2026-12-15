import {
  $applyNodeReplacement,
  DecoratorNode,
  type NodeKey,
  type SerializedLexicalNode,
  type Spread,
} from "lexical";
import type { ReactNode } from "react";

import type { MentionablePerson } from "@sentry/junior/api/schema";
import { ComposerMention } from "../ComposerMention";
import { mentionText } from "../composerMentionToken";

export type ComposerMentionPerson = Partial<MentionablePerson> & {
  slackUserId: string;
};

type SerializedComposerMention = Spread<
  { person: ComposerMentionPerson },
  SerializedLexicalNode
>;

export class ComposerMentionNode extends DecoratorNode<ReactNode> {
  __person: ComposerMentionPerson;

  static override getType(): string {
    return "composer-mention";
  }

  static override clone(node: ComposerMentionNode): ComposerMentionNode {
    return new ComposerMentionNode(node.__person, node.__key);
  }

  static override importJSON(
    json: SerializedComposerMention,
  ): ComposerMentionNode {
    return $createComposerMentionNode(json.person);
  }

  constructor(person: ComposerMentionPerson, key?: NodeKey) {
    super(key);
    this.__person = person;
  }

  override exportJSON(): SerializedComposerMention {
    return { ...super.exportJSON(), person: this.__person };
  }

  override createDOM(): HTMLElement {
    return document.createElement("span");
  }

  override updateDOM(): false {
    return false;
  }

  override isInline(): true {
    return true;
  }

  override getTextContent(): string {
    return mentionText(this.__person.slackUserId);
  }

  override decorate(): ReactNode {
    return <ComposerMention person={this.__person} />;
  }
}

export function $createComposerMentionNode(
  person: ComposerMentionPerson,
): ComposerMentionNode {
  return $applyNodeReplacement(new ComposerMentionNode(person));
}
