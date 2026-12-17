import { configureSync, getConfig, type Config } from "@logtape/logtape";
import { beforeEach } from "vitest";
import { createLogConfig, type EmittedLogRecord } from "@/chat/logging";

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

export function useLogRecords(): readonly EmittedLogRecord[] {
  const records = currentRecords();
  if (!records) throw new Error("tests/fixtures/logging.ts did not run");
  return records;
}

if (!isTestLogConfig(getConfig())) {
  configureTestLogging();
}

beforeEach(() => {
  currentRecords()?.splice(0);
});
