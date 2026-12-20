import {
  $applyNodeReplacement,
  TextNode,
  type EditorConfig,
  type LexicalNode,
  type NodeKey,
  type SerializedTextNode,
  type Spread,
} from "lexical";

import type {
  MarkdownLineKind,
  MarkdownSegment,
} from "./composerMarkdownSyntax";

type MarkerInfo = NonNullable<MarkdownSegment["marker"]> & {
  line: MarkdownLineKind;
};

type SerializedComposerMarker = Spread<
  { marker: MarkerInfo },
  SerializedTextNode
>;

const MARKER_CLASS = "text-dashboard-text-faint data-hidden:text-[0em]";
const LINE_MARKER_CLASS: Partial<Record<MarkdownLineKind, string>> = {
  bullet:
    "relative data-hidden:text-transparent data-hidden:before:absolute data-hidden:before:left-0 data-hidden:before:text-dashboard-text-muted data-hidden:before:content-['•']",
  ordered:
    "relative data-hidden:text-transparent data-hidden:before:absolute data-hidden:before:right-[0.25em] data-hidden:before:whitespace-nowrap data-hidden:before:text-dashboard-text-muted data-hidden:before:content-[attr(data-number)]",
  quote:
    "relative data-hidden:text-transparent data-hidden:before:absolute data-hidden:before:left-0 data-hidden:before:text-dashboard-text-faint data-hidden:before:content-['│']",
  rule: "text-dashboard-text-faint data-hidden:inline-block data-hidden:h-0 data-hidden:w-full data-hidden:border-t data-hidden:border-dashboard-border data-hidden:align-middle data-hidden:text-[0em]",
};

export class ComposerMarkerNode extends TextNode {
  __marker: MarkerInfo;

  static override getType(): string {
    return "composer-marker";
  }

  static override clone(node: ComposerMarkerNode): ComposerMarkerNode {
    return new ComposerMarkerNode(node.__text, node.__marker, node.__key);
  }

  static override importJSON(
    json: SerializedComposerMarker,
  ): ComposerMarkerNode {
    return $createComposerMarkerNode(json.text, json.marker).updateFromJSON(
      json,
    );
  }

  constructor(text: string, marker: MarkerInfo, key?: NodeKey) {
    super(text, key);
    this.__marker = marker;
  }

  override exportJSON(): SerializedComposerMarker {
    return { ...super.exportJSON(), marker: this.__marker };
  }

  override createDOM(config: EditorConfig): HTMLElement {
    const element = super.createDOM(config);
    element.dataset["composerMarker"] = this.__marker.edge;
    const lineClass =
      this.__marker.edge === "line"
        ? LINE_MARKER_CLASS[this.__marker.line]
        : undefined;
    element.className = `${element.className} ${lineClass ?? MARKER_CLASS}`;
    return element;
  }

  getMarker(): MarkerInfo {
    return this.getLatest().__marker;
  }
}

export function $createComposerMarkerNode(
  text: string,
  marker: MarkerInfo,
): ComposerMarkerNode {
  return $applyNodeReplacement(new ComposerMarkerNode(text, marker));
}

export function $isComposerMarkerNode(
  node: LexicalNode | null | undefined,
): node is ComposerMarkerNode {
  return node instanceof ComposerMarkerNode;
}
