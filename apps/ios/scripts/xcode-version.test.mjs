import assert from "node:assert/strict";
import { test } from "node:test";

import { writeXcodeVersion } from "./xcode-version.mjs";

/** The outputs that `writeXcodeVersion` sets for this `xcodebuild` output. */
async function outputsFor(stdout) {
  const outputs = {};
  const core = {
    info: () => undefined,
    setOutput: (name, value) => (outputs[name] = value),
  };
  const exec = { getExecOutput: async () => ({ stdout }) };
  await writeXcodeVersion({ core, exec });
  return outputs;
}

test("another Xcode build gets another version", async () => {
  const first = await outputsFor("Xcode 27.0\nBuild version 27A100\n");
  const again = await outputsFor("Xcode 27.0\nBuild version 27A100\n");
  const next = await outputsFor("Xcode 27.0\nBuild version 27A101\n");
  assert.match(first.version, /^[0-9a-f]{12}$/);
  assert.equal(again.version, first.version);
  assert.notEqual(next.version, first.version);
});
