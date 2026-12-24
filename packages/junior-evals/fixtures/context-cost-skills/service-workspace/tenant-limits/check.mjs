import { readFileSync, readdirSync } from "node:fs";

const FIELDS = ["flag", "perSecond", "burst", "mode", "owner"];
const dir = new URL("./services/", import.meta.url);
let failed = false;
for (const file of readdirSync(dir).sort()) {
  const { limits } = JSON.parse(readFileSync(new URL(file, dir), "utf8"));
  const missing = limits.flatMap((limit, index) =>
    FIELDS.filter((field) => !(field in limit)).map(
      (field) => `limits[${index}].${field}`,
    ),
  );
  failed ||= missing.length > 0;
  console.log(
    `${file}: ${limits.length} limits${missing.length > 0 ? `, missing ${missing.join(", ")}` : ""}`,
  );
}
process.exit(failed ? 1 : 0);
