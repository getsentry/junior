import { describe, expect, it } from "vitest";
import { bashWaitReason } from "@/chat/bash-waits/wait-command";

describe("bashWaitReason", () => {
  it.each([
    ["sleep 31", "bash_sleep"],
    ["sleep 1m && gh run view 1", "bash_sleep"],
    ["sleep 0.5m", "bash_sleep"],
    ["sleep 20 11", "bash_sleep"],
    ["sleep infinity", "bash_sleep"],
    [
      "until curl -sf https://api.example.com/status; do sleep 5; done",
      "bash_poll_loop",
    ],
    [
      "for i in $(seq 60); do wget -q https://example.com/ready && break; sleep 2; done",
      "bash_poll_loop",
    ],
    ["sleep 5", undefined],
    ["sleep 30", undefined],
    ["sleep 0m", undefined],
    ["docker compose up -d && sleep 10", undefined],
    ['sleep "$DELAY"', undefined],
    ["until curl -sf http://localhost:3000; do sleep 1; done", undefined],
    [
      "for i in $(seq 30); do curl -s http://127.0.0.1:8080/health && break; sleep 1; done",
      undefined,
    ],
    ["while pgrep -f build; do sleep 1; done", undefined],
    ["echo 'sleep 60'", undefined],
  ])("reads %j as %j", (command, reason) => {
    expect(bashWaitReason(command)).toBe(reason);
  });
});
