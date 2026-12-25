const UUID = "[\\da-fA-F]{8}(?:-[\\da-fA-F]{4}){3}-[\\da-fA-F]{12}";
const LONG_HEX = "(?=[a-f]*\\d)(?=\\d*[a-f])[\\da-f]{7,}";
const LONG_MIXED =
  "(?!\\d{8}T\\d)(?=[A-Za-z]*\\d)(?=\\d*[A-Za-z])[\\dA-Za-z]{12,}";
const ID_PATTERN = new RegExp(
  `(?<![\\dA-Za-z])(?:${UUID}|${LONG_HEX}|${LONG_MIXED})(?![\\dA-Za-z])`,
  "g",
);
const UNKNOWN_ID_MARK =
  "[ID not exact: read it with readThreadEvent at this line's seq]";

export function replaceUnknownIds(
  text: string,
  source: string,
): { replaced: number; text: string } {
  let replaced = 0;
  const checked = text.replace(ID_PATTERN, (id) => {
    if (source.includes(id)) return id;
    replaced += 1;
    return UNKNOWN_ID_MARK;
  });
  return { replaced, text: checked };
}
