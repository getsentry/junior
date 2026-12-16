import { randomUUID } from "node:crypto";
import { SANDBOX_CGROUP_ROOT } from "@/chat/sandbox/paths";
import type { SandboxSession } from "@/chat/sandbox/workspace";

export const MIN_MEASURED_COMMAND_MS = 1_000;
const READ_TIMEOUT_MS = 5_000;

const COUNTERS_SCRIPT = [
  `printf 'uptime_s %s\\n' "$(cut -d' ' -f1 /proc/uptime)"`,
  `awk '$1=="usage_usec"||$1=="throttled_usec"{print "cpu_"$1, $2}' ${SANDBOX_CGROUP_ROOT}/cpu.stat`,
  `awk -F'total=' '/^some/{print "cpu_pressure_usec", $2}' ${SANDBOX_CGROUP_ROOT}/cpu.pressure`,
  `awk -F'total=' '/^some/{print "memory_pressure_usec", $2}' ${SANDBOX_CGROUP_ROOT}/memory.pressure`,
].join("; ");

const END_ONLY_SCRIPT = [
  `printf 'cpu_count %s\\n' "$(nproc)"`,
  `printf 'memory_peak_bytes %s\\n' "$(cat ${SANDBOX_CGROUP_ROOT}/memory.peak)"`,
  `printf 'memory_limit_bytes %s\\n' "$(cat ${SANDBOX_CGROUP_ROOT}/memory.max)"`,
  `awk '$1=="anon"{print "memory_anon_bytes", $2}' ${SANDBOX_CGROUP_ROOT}/memory.stat`,
].join("; ");

export interface CommandResourceProbe {
  startScript: string;
  read: (
    session: Pick<SandboxSession, "runCommand">,
  ) => Promise<Record<string, number>>;
}

export function createCommandResourceProbe(): CommandResourceProbe {
  const path = `/tmp/.junior-resources-${randomUUID()}`;
  return {
    startScript: `{ ${COUNTERS_SCRIPT}; } >${path} 2>/dev/null || :`,
    async read(session) {
      const script = [
        `sed 's/^/start_/' ${path} 2>/dev/null`,
        `{ ${COUNTERS_SCRIPT}; ${END_ONLY_SCRIPT}; } 2>/dev/null | sed 's/^/end_/'`,
        `rm -f ${path}`,
      ].join("; ");
      try {
        const result = await session.runCommand({
          cmd: "bash",
          args: ["-c", script],
          signal: AbortSignal.timeout(READ_TIMEOUT_MS),
          timeoutMs: READ_TIMEOUT_MS,
        });
        return commandResourceAttributes(result.stdout);
      } catch {
        return {};
      }
    },
  };
}

function parseCounters(output: string): {
  start: Map<string, number>;
  end: Map<string, number>;
} {
  const start = new Map<string, number>();
  const end = new Map<string, number>();
  for (const line of output.split("\n")) {
    const match = /^(start|end)_(\w+) (\d+(?:\.\d+)?)$/.exec(line.trim());
    if (!match) continue;
    (match[1] === "start" ? start : end).set(match[2]!, Number(match[3]));
  }
  return { start, end };
}

export function commandResourceAttributes(
  output: string,
): Record<string, number> {
  const { start, end } = parseCounters(output);
  const attributes: Record<string, number> = {};
  const deltaMs = (key: string): number | undefined => {
    const before = start.get(key);
    const after = end.get(key);
    if (before === undefined || after === undefined || after < before) {
      return undefined;
    }
    return (after - before) / 1000;
  };
  const set = (name: string, value: number | undefined) => {
    if (value !== undefined && Number.isFinite(value)) {
      attributes[name] = value;
    }
  };

  const usageMs = deltaMs("cpu_usage_usec");
  set("app.sandbox.cpu.usage_ms", usageMs);
  set("app.sandbox.cpu.pressure_ms", deltaMs("cpu_pressure_usec"));
  set("app.sandbox.cpu.throttled_ms", deltaMs("cpu_throttled_usec"));
  set("app.sandbox.memory.pressure_ms", deltaMs("memory_pressure_usec"));
  set("app.sandbox.memory.peak_bytes", end.get("memory_peak_bytes"));
  set("app.sandbox.memory.anon_bytes", end.get("memory_anon_bytes"));
  set("app.sandbox.memory.limit_bytes", end.get("memory_limit_bytes"));

  const cpuCount = end.get("cpu_count");
  set("app.sandbox.cpu.count", cpuCount);
  const before = start.get("uptime_s");
  const after = end.get("uptime_s");
  if (
    usageMs !== undefined &&
    cpuCount &&
    before !== undefined &&
    after !== undefined &&
    after > before
  ) {
    const utilization = usageMs / ((after - before) * 1000 * cpuCount);
    set("app.sandbox.cpu.utilization", Math.min(1, utilization));
  }
  return attributes;
}
