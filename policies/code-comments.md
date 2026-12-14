# Code Comments

## Intent

Code has no comments. Agents rewrote comments with each change, so comments
did not keep intent from one session to the next. They also cost tokens and
reader attention. Names, types, tests, and `design/` carry intent.

## Policy

- Do not write comments in TypeScript or JavaScript. This includes JSDoc,
  file headers, and prose. `comments:check` fails on a comment.
- Write only TODOs and tool directives:
  - Lint and type directives, such as
    `oxlint-disable-next-line <rule> -- <reason>`, `@ts-expect-error`, and
    `ast-grep-ignore: <rule> -- <reason>`. Keep the reason in the directive.
  - `/** @deprecated */` with no text, so editors and lint mark each use.
  - `/** @runBuilt <tool> */` for `tool-annotations:check`.
  - `/// <reference>`, `@vitest-environment`, and `@vite-ignore`.
- A TODO starts with `TODO(owner):` or `TODO:`. It says what to do and
  when it is safe. A comment that holds a TODO holds nothing else.

## Exceptions

- Generated files and the eval fixture projects in
  `packages/junior-evals/fixtures/` keep their comments.
