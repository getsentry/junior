// Writes tests/fixtures/integration-durations.json from the Vitest JSON
// reports of a CI run on main:
//   gh run download <run> -R getsentry/junior -p 'vitest-report-*' -D reports
//   node scripts/integration-durations.mjs reports/*/vitest-report.json
import { readFileSync, writeFileSync } from "node:fs";

const PACKAGE_DIR = "/packages/junior/";
const OUTPUT = new URL(
  "../tests/fixtures/integration-durations.json",
  import.meta.url,
);

const reports = process.argv.slice(2);
if (reports.length === 0) {
  throw new Error("Pass one or more Vitest JSON report paths.");
}

const durations = {};
for (const report of reports) {
  const { testResults } = JSON.parse(readFileSync(report, "utf8"));
  for (const { name, startTime, endTime } of testResults) {
    const at = name.lastIndexOf(PACKAGE_DIR);
    if (at === -1) {
      throw new Error(`${name} is not in ${PACKAGE_DIR}`);
    }
    durations[name.slice(at + PACKAGE_DIR.length)] = Math.round(
      endTime - startTime,
    );
  }
}

const sorted = Object.fromEntries(
  Object.entries(durations).sort(([a], [b]) => (a < b ? -1 : 1)),
);
writeFileSync(OUTPUT, `${JSON.stringify(sorted, null, 2)}\n`);
console.log(
  `Wrote ${Object.keys(sorted).length} durations to ${OUTPUT.pathname}`,
);
