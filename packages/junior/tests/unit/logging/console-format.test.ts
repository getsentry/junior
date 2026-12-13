import { afterEach, describe, expect, it, vi } from "vitest";
import { log } from "@/chat/logging";

const ORIGINAL_NODE_ENV = process.env["NODE_ENV"];
const ORIGINAL_CI = process.env["CI"];
const ORIGINAL_LOG_FORMAT = process.env["JUNIOR_LOG_FORMAT"];
const ORIGINAL_STDOUT_IS_TTY = process.stdout.isTTY;
const ANSI_ESCAPE_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

function setStdoutIsTTY(value: boolean | undefined): void {
  Object.defineProperty(process.stdout, "isTTY", {
    configurable: true,
    value,
  });
}

function stripAnsi(value: string): string {
  return value.replace(ANSI_ESCAPE_RE, "");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  process.env["NODE_ENV"] = ORIGINAL_NODE_ENV;
  if (ORIGINAL_CI === undefined) {
    delete process.env["CI"];
  } else {
    process.env["CI"] = ORIGINAL_CI;
  }
  if (ORIGINAL_LOG_FORMAT === undefined) {
    delete process.env["JUNIOR_LOG_FORMAT"];
  } else {
    process.env["JUNIOR_LOG_FORMAT"] = ORIGINAL_LOG_FORMAT;
  }
  setStdoutIsTTY(ORIGINAL_STDOUT_IS_TTY);
});

describe("console log formatting", () => {
  it("uses a compact summary in development worker runtimes", () => {
    process.env["NODE_ENV"] = "development";
    delete process.env["CI"];
    delete process.env["JUNIOR_LOG_FORMAT"];
    setStdoutIsTTY(false);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-14T16:29:00.133Z"));

    const infoSpy = vi
      .spyOn(console, "info")
      .mockImplementation(() => undefined);

    log.info(
      "startup.discovery.completed",
      {
        "app.plugin.count": 2,
        "app.skill.count": 3,
        "app.file.directories": [
          "/home/dcramer/src/junior/apps/example/node_modules/@sentry/junior-github",
        ],
      },
      "Discovered skills",
    );

    expect(infoSpy).toHaveBeenCalledTimes(1);
    const line = stripAnsi(String(infoSpy.mock.calls[0]?.[0] ?? ""));
    expect(line).toMatch(
      /^\d{2}:\d{2}:\d{2} INF Discovered skills plugins=2 skills=3$/,
    );
    expect(line).not.toContain("event.name=");
    expect(line).not.toContain("app.file.directories=");
  });

  it("labels plugin heartbeat summary fields", () => {
    process.env["NODE_ENV"] = "development";
    delete process.env["CI"];
    delete process.env["JUNIOR_LOG_FORMAT"];
    setStdoutIsTTY(false);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-14T16:29:00.133Z"));

    const infoSpy = vi
      .spyOn(console, "info")
      .mockImplementation(() => undefined);

    log.info(
      "plugin.heartbeat.dispatched",
      {
        "app.dispatch.count": 1,
        "app.plugin.name": "scheduler",
      },
      "Plugin heartbeat dispatched agent work",
    );

    expect(infoSpy).toHaveBeenCalledTimes(1);
    const line = stripAnsi(String(infoSpy.mock.calls[0]?.[0] ?? ""));
    expect(line).toMatch(
      /^\d{2}:\d{2}:\d{2} INF Plugin heartbeat dispatched agent work plugin=scheduler dispatches=1$/,
    );
  });

  it("keeps the structured formatter in production", () => {
    process.env["NODE_ENV"] = "production";
    delete process.env["CI"];
    delete process.env["JUNIOR_LOG_FORMAT"];
    setStdoutIsTTY(false);
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-14T16:29:00.133Z"));

    const infoSpy = vi
      .spyOn(console, "info")
      .mockImplementation(() => undefined);

    log.info(
      "startup.discovery.completed",
      {
        "app.plugin.name": "github",
        "messaging.destination.name": "C123",
      },
      "Discovered skills",
    );

    expect(infoSpy).toHaveBeenCalledTimes(1);
    const line = stripAnsi(String(infoSpy.mock.calls[0]?.[0] ?? ""));
    expect(line).toContain("2026-04-14T16:29:00.133Z INF Discovered skills");
    expect(line).toContain("event.name=startup.discovery.completed");
    expect(line).toContain("app.plugin.name=github");
    expect(line).not.toContain("messaging.destination.name=C123");

    infoSpy.mockClear();
    log.info("oauth.callback.completed", {
      "messaging.destination.name": "C123",
    });
    expect(String(infoSpy.mock.calls[0]?.[0] ?? "")).toContain(
      "messaging.destination.name=C123",
    );
  });
});
