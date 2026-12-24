import { readFileSync, readdirSync } from "node:fs";

const dir = new URL("../src/", import.meta.url);
for (const file of readdirSync(dir).sort()) {
  if (file === "respond.mjs") continue;
  const source = readFileSync(new URL(file, dir), "utf8");
  console.log(`${file}: ${/\breply\(/.test(source) ? "v2" : "v1"}`);
}
