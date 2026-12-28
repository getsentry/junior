import { markdownNodes, parseMarkdown } from "@sentry/junior-plugin-api";
import type { SkillMetadata } from "@/chat/skill-types";

function isCommonEnvironmentVariable(name: string): boolean {
  return [
    "HOME",
    "LANG",
    "PATH",
    "PWD",
    "SHELL",
    "TEMP",
    "TERM",
    "TMP",
    "TMPDIR",
    "USER",
  ].includes(name.toUpperCase());
}

const DOLLAR_REFERENCE =
  /(?<![a-z0-9$])\$([a-z0-9]+(?:-[a-z0-9]+)*)(?![a-z0-9]|[-_][a-z0-9])/gi;
const SLASH_REFERENCE = /(?:^|\s)\/([a-z0-9]+(?:-[a-z0-9]+)*)(?![a-z0-9/-])/gi;

function referenceMatches(
  text: string,
  pattern: RegExp,
): { index: number; name: string }[] {
  return [...text.matchAll(pattern)].flatMap((match) =>
    match[1] ? [{ index: match.index, name: match[1].toLowerCase() }] : [],
  );
}

function dollarReferenceMatches(text: string) {
  return referenceMatches(text, DOLLAR_REFERENCE).filter(
    ({ name }) => !isCommonEnvironmentVariable(name),
  );
}

function codeRanges(text: string): [number, number][] {
  return markdownNodes(parseMarkdown(text), ["code", "inlineCode"]).map(
    ({ position }) => [position?.start.offset ?? 0, position?.end.offset ?? 0],
  );
}

export function skillReferences(
  text: string,
  availableSkills: SkillMetadata[],
): string[] {
  const matches = [
    ...dollarReferenceMatches(text),
    ...referenceMatches(text, SLASH_REFERENCE),
  ];
  const code = matches.length > 0 ? codeRanges(text) : [];
  const names = matches
    .filter(
      ({ index }) =>
        !code.some(([start, end]) => index >= start && index < end),
    )
    .sort((left, right) => left.index - right.index)
    .map(({ name }) => name)
    .filter((name) => availableSkills.some((skill) => skill.name === name));
  return [...new Set(names)];
}

export function skillBodyReferences(body: string): string[] {
  return [...new Set(dollarReferenceMatches(body).map(({ name }) => name))];
}
