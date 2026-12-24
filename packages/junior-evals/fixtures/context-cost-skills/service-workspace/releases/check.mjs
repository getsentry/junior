import { readFileSync } from "node:fs";

const entries = JSON.parse(
  readFileSync(new URL("./rollback.json", import.meta.url), "utf8"),
);
const bad = entries.filter(
  ({ build, region, image }) =>
    !Number.isInteger(build) ||
    !/^[a-z]+\d$/.test(region) ||
    !/^img-[0-9a-f]{16}$/.test(image),
);
console.log(`${entries.length} entries, ${bad.length} with a bad format`);
process.exit(bad.length > 0 ? 1 : 0);
