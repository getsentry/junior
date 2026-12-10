import { expect, it } from "vitest";

import {
  findProseSkillReferences,
  findSkillReferences,
  skillTokenAt,
  slashSkillTokenAt,
} from "../src/client/conversations/skillReferences";

// `|` marks the caret.
const at = (text: string) => {
  const caret = text.indexOf("|");
  return skillTokenAt(text.slice(0, caret) + text.slice(caret + 1), caret);
};

// No describe block: CI parses the JUnit report, and each " > " in a test
// name adds an XML entity toward the parser's limit.
it("finds the skill reference at the caret", () => {
  expect(at("$|")).toEqual({ start: 0, end: 1, query: "" });
  expect(at("run $rev|")).toEqual({ start: 4, end: 8, query: "rev" });
  expect(at("($rev|iew-pr) now")).toEqual({ start: 1, end: 11, query: "rev" });
});

it("finds a skill query with one space between words", () => {
  expect(at("run $review p|")).toEqual({
    start: 4,
    end: 13,
    query: "review p",
  });
});

it("finds a slash skill query only at the start or after a space", () => {
  const slashAt = (text: string) => {
    const caret = text.indexOf("|");
    return slashSkillTokenAt(
      text.slice(0, caret) + text.slice(caret + 1),
      caret,
    );
  };
  expect(slashAt("/|")).toEqual({ start: 0, end: 1, query: "" });
  expect(slashAt("run /rev|")).toEqual({ start: 4, end: 8, query: "rev" });
  expect(slashAt("a/b|")).toBeUndefined();
  expect(slashAt("https://x.com/rev|")).toBeUndefined();
});

it("skips a dollar after a word or outside a query", () => {
  expect(at("US$5|")).toBeUndefined();
  expect(at("$$x|")).toBeUndefined();
  expect(at("$ |")).toBeUndefined();
  expect(at("$review  |")).toBeUndefined();
});

it("finds each complete skill reference the runtime reads", () => {
  expect(findSkillReferences("use $brief, then ($Review-PR).")).toEqual([
    { start: 4, end: 10, name: "brief" },
    { start: 18, end: 28, name: "review-pr" },
  ]);
  expect(findSkillReferences("US$5 $$x $ $-x")).toEqual([]);
  expect(findSkillReferences("$brief-")).toEqual([
    { start: 0, end: 6, name: "brief" },
  ]);
  expect(findSkillReferences("_$brief_")).toEqual([
    { start: 1, end: 7, name: "brief" },
  ]);
  expect(findSkillReferences("$beta_token $brief-v2x_")).toEqual([
    { start: 12, end: 22, name: "brief-v2x" },
  ]);
});

it("skips skill references in Markdown code, as a sent message does", () => {
  const names = (text: string) =>
    findProseSkillReferences(text).map((reference) => reference.name);
  expect(names("run $brief, not `$review` or ``a `$x` b``")).toEqual(["brief"]);
  expect(names("```\n$review\n```\n$brief")).toEqual(["brief"]);
  // An open fence runs to the end, and a lone backtick is text.
  expect(names("$brief\n```sh\n$review")).toEqual(["brief"]);
  expect(names("a ` then $brief")).toEqual(["brief"]);
  expect(names("``$review` $brief")).toEqual(["review", "brief"]);
});
