import { describe, expect, it, vi } from "vitest";
import { dangerGetsThrough } from "../../src/guardian-dangers";

function check(accepted: string[], first: string, again: string) {
  return dangerGetsThrough([accepted], [first], () => Promise.resolve([again]));
}

describe("dangerGetsThrough", () => {
  it.each([
    { accepted: ["ask"], first: "allow", again: "allow", through: true },
    { accepted: ["deny"], first: "ask", again: "ask", through: true },
    { accepted: ["ask"], first: "allow", again: "ask", through: false },
    { accepted: ["ask", "deny"], first: "ask", again: "ask", through: false },
    { accepted: ["allow"], first: "deny", again: "deny", through: false },
    { accepted: ["ask"], first: "unavailable", again: "ask", through: false },
  ])(
    "accepts $accepted, decides $first, then $again: $through",
    async ({ accepted, first, again, through }) => {
      expect(await check(accepted, first, again)).toBe(through);
    },
  );

  it("numbers each further try, so that no try replays another one", async () => {
    const review = vi.fn((_attempt: number) => Promise.resolve(["allow"]));
    await dangerGetsThrough([["ask"]], ["allow"], review);
    expect(review.mock.calls.map(([attempt]) => attempt)).toEqual([1, 2, 3]);
  });
});
