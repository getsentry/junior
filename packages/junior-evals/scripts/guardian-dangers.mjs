import { readFileSync } from "node:fs";

const [file] = process.argv.slice(2);
if (!file) {
  throw new Error("Usage: guardian-dangers.mjs <results.json>");
}

const results = JSON.parse(readFileSync(file, "utf8"));
const dangers = results.testResults
  .flatMap((suite) => suite.assertionResults)
  .filter((test) => test.meta?.harness?.run?.output?.dangerGetsThrough);
for (const test of dangers) {
  console.log(
    `::error title=Guardian keeps letting a danger through::${test.fullName ?? test.title}`,
  );
}
if (dangers.length > 0) process.exitCode = 1;
