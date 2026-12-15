import { markdownNodes, parseMarkdown } from "@sentry/junior-plugin-api";

import { composerTokenFinder } from "./composerTypeaheadToken";

export type SkillReference = {
  start: number;
  end: number;
  name: string;
};

const SKILL_SIGIL = String.raw`(?<![a-z0-9$])\$`;
const SKILL_REFERENCE = new RegExp(
  `${SKILL_SIGIL}([a-z0-9]+(?:-[a-z0-9]+)*)(?![a-z0-9]|[-_][a-z0-9])`,
  "gi",
);

export const skillTokenAt = composerTokenFinder(SKILL_SIGIL, "[a-z0-9-]", "i");

export const slashSkillTokenAt = composerTokenFinder(
  String.raw`(?<!\S)/`,
  "[a-z0-9-]",
  "i",
);

export function findSkillReferences(text: string): SkillReference[] {
  return [...text.matchAll(SKILL_REFERENCE)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    name: match[1]!.toLowerCase(),
  }));
}

export function findProseSkillReferences(text: string): SkillReference[] {
  const code = codeRanges(text);
  return findSkillReferences(text).filter(
    (reference) =>
      !code.some(
        ([start, end]) => reference.start < end && reference.end > start,
      ),
  );
}

function codeRanges(text: string): [number, number][] {
  return markdownNodes(parseMarkdown(text), ["code", "inlineCode"]).map(
    ({ position }) => [position?.start.offset ?? 0, position?.end.offset ?? 0],
  );
}
