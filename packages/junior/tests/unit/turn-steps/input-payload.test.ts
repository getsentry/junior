import { describe, expect, it } from "vitest";
import {
  turnInputPayloadSchema,
  turnInputPayloadWriteSchema,
} from "@/turn-records/input-payload";

const payload = {
  text: "Check the deploy.",
  actor: { platform: "slack", teamId: "T0TEST", userId: "U0TEST" },
};

describe("Turn input payload", () => {
  it("rejects an unknown key on a write and drops it on a read", () => {
    const withUnknownKey = { ...payload, madeUpKey: "MADE-UP" };

    expect(turnInputPayloadWriteSchema.parse(payload)).toEqual(payload);
    expect(() => turnInputPayloadWriteSchema.parse(withUnknownKey)).toThrow(
      "madeUpKey",
    );
    expect(turnInputPayloadSchema.parse(withUnknownKey)).toEqual(payload);
  });
});
