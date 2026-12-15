import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import pLimit from "p-limit";

const READ_CONCURRENCY = 64;

export function listRepoFiles(root) {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter((file) => file && fs.existsSync(path.join(root, file)));
  return [...new Set(files)].sort();
}

export function readRepoFiles(root, files) {
  return pLimit(READ_CONCURRENCY).map(files, async (file) => ({
    path: file,
    contents: await fs.promises.readFile(path.join(root, file), "utf8"),
  }));
}
