import { describe, expect, it } from "vitest";
import { desktopAvailable } from "@/cli/acp-bridge/loopback";
import { setupEndpoint } from "@/cli/acp-bridge/setup";
import { parseAcpUrl } from "@/cli/acp";

const URL_ARG = "https://junior.example.com/api/acp";

describe("junior acp arguments", () => {
  it("uses manual codes over SSH and in headless sessions", () => {
    expect(desktopAvailable({}, "darwin")).toBe(true);
    expect(desktopAvailable({ WAYLAND_DISPLAY: "wayland-0" }, "linux")).toBe(
      true,
    );
    expect(desktopAvailable({}, "linux")).toBe(false);
    expect(
      desktopAvailable({ SSH_CONNECTION: "ssh", DISPLAY: ":0" }, "linux"),
    ).toBe(false);
    expect(desktopAvailable({ NO_BROWSER: "true" }, "darwin")).toBe(false);
  });

  it("reads the URL from separate, joined, and single-string arguments", () => {
    expect(parseAcpUrl(["--url", URL_ARG], {})).toBe(URL_ARG);
    expect(parseAcpUrl([`--url=${URL_ARG}`], {})).toBe(URL_ARG);
    expect(parseAcpUrl([`--url ${URL_ARG}`], {})).toBe(URL_ARG);
    expect(parseAcpUrl([""], { JUNIOR_ACP_URL: URL_ARG })).toBe(URL_ARG);
  });

  it("prefers the explicit URL to the environment", () => {
    expect(
      parseAcpUrl(["--url", URL_ARG], {
        JUNIOR_ACP_URL: "https://other.example.com/api/acp",
      }),
    ).toBe(URL_ARG);
  });

  it("accepts a deployment origin, an endpoint, or a local test server during setup", () => {
    expect(setupEndpoint(" https://junior.example.com/ ")).toBe(URL_ARG);
    expect(setupEndpoint(URL_ARG)).toBe(URL_ARG);
    expect(setupEndpoint("http://127.0.0.1:3099")).toBe(
      "http://127.0.0.1:3099/api/acp",
    );
  });

  it.each([
    "http://junior.example.com",
    "file:///tmp",
    "https://user@example.com",
    URL_ARG + "?token=example",
    URL_ARG + "#example",
  ])("rejects unsafe saved URLs (%s)", (value) => {
    expect(() => setupEndpoint(value)).toThrow("HTTPS");
  });

  it("rejects insecure overrides except for local development", () => {
    expect(
      parseAcpUrl(["--url", "http://junior.example.com/api/acp"], {}),
    ).toBeUndefined();
    expect(
      parseAcpUrl([], { JUNIOR_ACP_URL: "http://localhost:3099/api/acp" }),
    ).toBe("http://localhost:3099/api/acp");
  });

  it("rejects unknown arguments and non-web URLs", () => {
    expect(parseAcpUrl(["--verbose"], { JUNIOR_ACP_URL: URL_ARG })).toBe(
      undefined,
    );
    expect(parseAcpUrl(["--url", "file:///etc/passwd"], {})).toBe(undefined);
    expect(parseAcpUrl([], {})).toBe(undefined);
  });
});
