import { describe, expect, it } from "vitest";

import { tableMarkdown } from "../src/client/display-text/tableMarkdown";

// Mirror the position Markdown parsers give a table that starts at `table`.
function tableIn(source: string, table: string) {
  const start = source.indexOf(table);
  const lineStart = source.lastIndexOf("\n", start) + 1;
  return tableMarkdown(source, {
    end: { offset: start + table.length },
    start: { column: start - lineStart + 1, offset: start },
  });
}

describe("tableMarkdown", () => {
  it("reads only the table from its message", () => {
    const table = "| a | b |\n| - | - |\n| **1** | [2](https://x.example) |";
    expect(tableIn(`Results:\n\n${table}\n\nDone.`, table)).toBe(table);
  });

  it("drops the quote and list prefixes of its rows", () => {
    expect(
      tableIn("> | a |\n> | - |\n> | 1 |", "| a |\n> | - |\n> | 1 |"),
    ).toBe("| a |\n| - |\n| 1 |");
    expect(
      tableIn("- item\n\n  | a |\n  | - |\n  | 1 |", "| a |\n  | - |\n  | 1 |"),
    ).toBe("| a |\n| - |\n| 1 |");
  });

  it("reads nothing without source offsets", () => {
    expect(tableMarkdown("| a |", undefined)).toBeUndefined();
  });
});
