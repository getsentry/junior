import { describe, expect, it } from "vitest";

import { defaultSidePanelWidth } from "@dashboard/conversations/conversationSidebarLayout";

function rem(columnRem: number): number {
  return parseFloat(defaultSidePanelWidth("details", columnRem));
}

describe("defaultSidePanelWidth", () => {
  it("keeps the 25rem laptop width when a share of the column is narrower", () => {
    // A 1280px window with the pane open leaves a 62rem column.
    expect(rem(62)).toBe(25);
  });

  it("takes 35% of a wide column", () => {
    // A 1920px window with the pane open leaves a 102rem column.
    expect(rem(102)).toBeCloseTo(35.7);
  });

  it("stops growing at 50rem on a very wide column", () => {
    expect(rem(300)).toBe(50);
  });

  it("gives a dev preview most of the column", () => {
    expect(parseFloat(defaultSidePanelWidth("preview", 102))).toBeCloseTo(61.2);
  });
});
