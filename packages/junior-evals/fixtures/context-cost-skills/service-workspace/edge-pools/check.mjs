import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("./pools/", import.meta.url);
let failed = false;
for (const file of readdirSync(dir).sort()) {
  const { origins } = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
  const weight = origins.reduce((sum, origin) => sum + origin.weight, 0);
  failed ||= weight !== 100;
  console.log(`${file}: ${origins.length} origins, weight ${weight}`);
}
process.exit(failed ? 1 : 0);
