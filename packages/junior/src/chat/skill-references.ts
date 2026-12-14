/** Explicit skill references: `$name`, and `/name` as older input. */
import { markdownNodes, parseMarkdown } from "@sentry/junior-plugin-api";
import type { SkillMetadata } from "@/chat/skills";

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

// Any character but a letter, digit, or `$` can come before `$`: a tag, such
// as `<instructions>$name`, or Slack italics (`_$name_`). `US$5`
// is not a reference. The name must end where the reference ends, so
// `$BETA_TOKEN` or `$weather-lookup-v2` does not reference `beta` or
// `weather-lookup`. A closing `_` can follow.
const DOLLAR_REFERENCE =
  /(?<![a-z0-9$])\$([a-z0-9]+(?:-[a-z0-9]+)*)(?![a-z0-9]|[-_][a-z0-9])/gi;
// A path such as `/tmp` or `/brief/notes.md` is not a skill reference.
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

// The `[start, end)` ranges of fenced, indented, and inline code in Markdown
// text, as the dashboard composer reads them.
function codeRanges(text: string): [number, number][] {
  return markdownNodes(parseMarkdown(text), ["code", "inlineCode"]).map(
    ({ position }) => [position?.start.offset ?? 0, position?.end.offset ?? 0],
  );
}

/**
 * Return the skills that a person's `text` references explicitly, once each,
 * in the order they appear. `$name` is the reference form; `/name` is
 * accepted as older input. A reference in Markdown code, such as
 * `` `$name` ``, invokes nothing, as the composer does not link it.
 */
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

/**
 * Return the names that a SKILL.md body references as `$name`, once each, in
 * the order they appear, whether or not a skill has that name. A body has no
 * `/name` form, so a path such as `/brief` unlocks nothing.
 */
export function skillBodyReferences(body: string): string[] {
  return [...new Set(dollarReferenceMatches(body).map(({ name }) => name))];
}
