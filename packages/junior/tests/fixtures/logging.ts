import { configureSync, getConfig, type Config } from "@logtape/logtape";
import { beforeEach } from "vitest";
import { logContextStorage } from "@/chat/log-context";
import { createLogConfig, type EmittedLogRecord } from "@/chat/logging";

/** The test config also holds the records, so a later setup run finds them. */
interface TestLogConfig extends Config<string, string> {
  records: EmittedLogRecord[];
}

function isTestLogConfig(config: unknown): config is TestLogConfig {
  return (
    typeof config === "object" &&
    config !== null &&
    "records" in config &&
    Array.isArray(config.records)
  );
}

/**
 * Configure Junior's logging as `initSentry()` does, and also keep each record
 * for `useLogRecords()`.
 */
export function configureTestLogging(
  env: NodeJS.ProcessEnv = process.env,
): void {
  const records = currentRecords() ?? [];
  const config: TestLogConfig = {
    ...createLogConfig(env, { test: (record) => records.push(record) }),
    records,
    reset: true,
  };
  configureSync(config);
}

function currentRecords(): EmittedLogRecord[] | undefined {
  const config = getConfig();
  return isTestLogConfig(config) ? config.records : undefined;
}

/** The records that the current test logged, oldest first. */
export function useLogRecords(): readonly EmittedLogRecord[] {
  const records = currentRecords();
  if (!records) throw new Error("tests/fixtures/logging.ts did not run");
  return records;
}

// Each configure adds a process exit listener, so files that share a worker
// reuse the config while it binds this module graph's log context.
const existing = getConfig();
if (
  !isTestLogConfig(existing) ||
  existing.contextLocalStorage !== logContextStorage
) {
  configureTestLogging();
}

beforeEach(() => {
  currentRecords()?.splice(0);
});
