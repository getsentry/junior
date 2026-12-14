import { describe, expect, it } from "vitest";
import { commandResourceAttributes } from "@/chat/sandbox/command-resources";

describe("commandResourceAttributes", () => {
  it("turns counter snapshots into deltas and utilization", () => {
    const output = [
      "start_uptime_s 100.00",
      "start_cpu_usage_usec 1000000",
      "start_cpu_throttled_usec 0",
      "start_cpu_pressure_usec 500",
      "start_memory_pressure_usec 0",
      "end_uptime_s 102.00",
      "end_cpu_usage_usec 5000000",
      "end_cpu_throttled_usec 0",
      "end_cpu_pressure_usec 250500",
      "end_memory_pressure_usec 1000",
      "end_cpu_count 4",
      "end_memory_peak_bytes 3000000000",
      "end_memory_limit_bytes 8589934592",
      "end_memory_anon_bytes 150000000",
    ].join("\n");

    expect(commandResourceAttributes(output)).toEqual({
      "app.sandbox.cpu.usage_ms": 4000,
      "app.sandbox.cpu.pressure_ms": 250,
      "app.sandbox.cpu.throttled_ms": 0,
      "app.sandbox.memory.pressure_ms": 1,
      "app.sandbox.memory.peak_bytes": 3000000000,
      "app.sandbox.memory.anon_bytes": 150000000,
      "app.sandbox.memory.limit_bytes": 8589934592,
      "app.sandbox.cpu.count": 4,
      "app.sandbox.cpu.utilization": 0.5,
    });
  });

  it("keeps end-only values when the start snapshot is missing", () => {
    // `memory.max` reads `max` when there is no limit.
    const output = [
      "end_uptime_s 102.00",
      "end_cpu_usage_usec 5000000",
      "end_cpu_count 2",
      "end_memory_peak_bytes 1000",
      "end_memory_limit_bytes max",
    ].join("\n");

    expect(commandResourceAttributes(output)).toEqual({
      "app.sandbox.cpu.count": 2,
      "app.sandbox.memory.peak_bytes": 1000,
    });
  });

  it("returns nothing for output without counters", () => {
    expect(commandResourceAttributes("bash: awk: command not found\n")).toEqual(
      {},
    );
  });
});
