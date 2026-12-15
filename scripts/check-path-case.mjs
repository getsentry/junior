import path from "node:path";

const MODULE_EXTENSIONS = new Set([".js", ".jsx", ".mjs", ".ts", ".tsx"]);

export function checkPathCase(files) {
  const seen = new Map();
  const errors = [];
  for (const file of [...files].sort()) {
    const ext = path.posix.extname(file);
    if (!MODULE_EXTENSIONS.has(ext)) continue;
    const stem = file.slice(0, file.length - ext.length);
    const key = stem.toLowerCase();
    const other = seen.get(key);
    if (other === undefined) {
      seen.set(key, { file, stem });
    } else if (other.stem !== stem) {
      errors.push(
        `${file}: its name differs only in case from ${other.file}. Give one of them a name that says its role.`,
      );
    }
  }
  return errors;
}

export function run({ files }) {
  return checkPathCase(files);
}
