import fs from "node:fs";
import path from "node:path";
import { CONSTRUCTS, SURFACES } from "./reply-rendering-constructs.mjs";

const REGISTRY = "scripts/reply-rendering-constructs.mjs";
const BASELINE = "scripts/reply-rendering-baseline.json";
const HOW = new Set(["native", "fallback", "unsupported"]);

export const HANDLERS = [
  {
    surface: "dashboard",
    file: "packages/junior-dashboard/src/client/display-text/markdown.tsx",
    block: "const COMPONENTS: Components = {",
    name: /^ {2}(\w+):/gm,
  },
  {
    surface: "dashboard",
    file: "packages/junior-dashboard/src/client/threads/TranscriptMessageView.tsx",
    block: "switch (card.kind) {",
    name: /case "(\w+)":/g,
    prefix: "card:",
  },
  {
    surface: "slack",
    file: "packages/junior/src/chat/slack/cards.ts",
    block: "export function renderSlackCard(",
    name: /case "(\w+)":/g,
    prefix: "card:",
  },
  {
    surface: "ios",
    file: "apps/ios/Packages/JuniorKit/Sources/JuniorKit/Markdown/MarkdownBlock.swift",
    block: "public indirect enum MarkdownBlock",
    name: /^ {2}case (\w+)/gm,
  },
];

export function handledNames(source, handler) {
  const start = source.indexOf(handler.block);
  if (start === -1) return undefined;
  const lineStart = source.lastIndexOf("\n", start) + 1;
  const indent = source.slice(lineStart, start).replace(/\S.*/, "");
  const end = source.indexOf(`\n${indent}}`, start);
  const block = source.slice(start, end === -1 ? undefined : end);
  return [...block.matchAll(handler.name)].map(
    (match) => `${handler.prefix ?? ""}${match[1]}`,
  );
}

function describe(id, surface, support) {
  return `${id} on ${surface} (${support.file})`;
}

export function checkRegistry({
  constructs,
  surfaces,
  handlers,
  read,
  baseline,
}) {
  const errors = [];
  const claimed = new Map();
  for (const { id, support } of constructs) {
    for (const surface of Object.keys(surfaces)) {
      const entry = support[surface];
      if (!entry) {
        errors.push(`${id} has no entry for ${surface} in ${REGISTRY}.`);
        continue;
      }
      if (!HOW.has(entry.how) || (entry.how !== "native" && !entry.note)) {
        errors.push(
          `${describe(id, surface, entry)}: set how to native, or to fallback or unsupported with a note.`,
        );
      }
      if (!read(entry.file)?.includes(entry.marker)) {
        errors.push(
          `${describe(id, surface, entry)}: the file does not contain "${entry.marker}". Point the entry at the renderer code.`,
        );
      }
      const key = `${id}/${surface}`;
      if (entry.how === "unsupported" && !baseline.has(key)) {
        errors.push(
          `${describe(id, surface, entry)} is unsupported: ${entry.note}. Render it there, natively or with a fallback that keeps its content, then update ${REGISTRY}.`,
        );
      }
      if (entry.how !== "unsupported" && baseline.has(key)) {
        errors.push(
          `${describe(id, surface, entry)} renders now. Remove "${key}" from ${BASELINE}.`,
        );
      }
      for (const name of entry.handles ?? []) {
        claimed.set(`${surface}:${name}`, { id, name, surface });
      }
    }
  }

  const found = new Set();
  for (const handler of handlers) {
    const names = handledNames(read(handler.file) ?? "", handler);
    if (!names) {
      errors.push(
        `${handler.file} no longer contains "${handler.block}". Update HANDLERS in scripts/check-reply-rendering.mjs.`,
      );
      continue;
    }
    for (const name of names) {
      const key = `${handler.surface}:${name}`;
      found.add(key);
      if (!claimed.has(key)) {
        errors.push(
          `${handler.file} renders "${name}" on ${handler.surface}, which no construct in ${REGISTRY} handles. Add it to a construct, with an entry for every surface.`,
        );
      }
    }
  }
  const listedSurfaces = new Set(handlers.map((handler) => handler.surface));
  for (const [key, { id, name, surface }] of claimed) {
    if (listedSurfaces.has(surface) && !found.has(key)) {
      errors.push(
        `${id} handles "${name}" on ${surface}, which no renderer in HANDLERS lists.`,
      );
    }
  }
  return errors;
}

export function run({ root }) {
  const read = (file) => {
    const full = path.join(root, file);
    return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : undefined;
  };
  return checkRegistry({
    constructs: CONSTRUCTS,
    surfaces: SURFACES,
    handlers: HANDLERS,
    read,
    baseline: new Set(JSON.parse(read(BASELINE) ?? "[]")),
  });
}
