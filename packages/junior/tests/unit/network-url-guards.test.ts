import { describe, expect, it } from "vitest";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { assertPublicUrl } from "@/chat/tool-support/web/network";

// A literal address needs no lookup.
const noLookup = async () => {
  throw new Error("Unexpected hostname lookup");
};

describe("network URL guards", () => {
  it("blocks IPv4-mapped IPv6 loopback addresses", async () => {
    await expect(
      assertPublicUrl("http://[::ffff:127.0.0.1]/", noLookup),
    ).rejects.toMatchObject({
      name: "ToolInputError",
      message: "Private IPv6 addresses are blocked. Use a public URL.",
    });
  });

  it("blocks IPv6 link-local addresses across fe80::/10", async () => {
    await expect(
      assertPublicUrl("http://[fe90::1]/", noLookup),
    ).rejects.toBeInstanceOf(ToolInputError);
  });

  it("blocks hostnames that resolve to IPv4-mapped private IPv6", async () => {
    const lookup = async () => [{ address: "::ffff:127.0.0.1", family: 6 }];

    await expect(
      assertPublicUrl("https://example.com/path", lookup),
    ).rejects.toMatchObject({
      name: "ToolInputError",
      message: "Resolved to a private IPv6 address. Use a public URL.",
    });
  });
});
