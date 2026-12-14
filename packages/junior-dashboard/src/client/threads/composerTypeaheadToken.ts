export type ComposerToken = {
  start: number;
  end: number;
  query: string;
};

export function composerTokenFinder(
  trigger: string,
  nameChar: string,
  flags: string,
): (text: string, caret: number) => ComposerToken | undefined {
  const beforeCaret = new RegExp(
    `${trigger}((?:${nameChar}+(?: ${nameChar}+)* ?)?)$`,
    flags,
  );
  const afterCaret = new RegExp(`^${nameChar}*`, flags);
  return (text, caret) => {
    const match = beforeCaret.exec(text.slice(0, caret));
    if (!match) return undefined;
    const rest = match[1]!.endsWith(" ")
      ? ""
      : (afterCaret.exec(text.slice(caret))?.[0] ?? "");
    return { start: match.index, end: caret + rest.length, query: match[1]! };
  };
}
