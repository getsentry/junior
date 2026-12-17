import { describe, expect, it } from "vitest";
import { parseAcpUrl } from "@/cli/acp";

const URL_ARG = "https://junior.example.com/api/acp";

describe("junior acp arguments", () => {
  it("reads the URL from separate, joined, and single-string arguments", () => {
    expect(parseAcpUrl(["--url", URL_ARG], {})).toBe(URL_ARG);
    expect(parseAcpUrl([`--url=${URL_ARG}`], {})).toBe(URL_ARG);
    expect(parseAcpUrl([`--url ${URL_ARG}`], {})).toBe(URL_ARG);
    expect(parseAcpUrl([""], { JUNIOR_ACP_URL: URL_ARG })).toBe(URL_ARG);
  });

  it("rejects unknown arguments and non-web URLs", () => {
    expect(parseAcpUrl(["--verbose"], { JUNIOR_ACP_URL: URL_ARG })).toBe(
      undefined,
    );
    expect(parseAcpUrl(["--url", "file:///etc/passwd"], {})).toBe(undefined);
    expect(parseAcpUrl([], {})).toBe(undefined);
  });
});
