import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { isIosOnlyPush } from "./ci-push-paths.mjs";

function repository(t) {
  const cwd = mkdtempSync(join(tmpdir(), "ci-push-paths-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("config", "user.name", "CI test");
  git("config", "user.email", "ci-test@example.com");
  const write = (path, content = path) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), content);
  };
  const commit = () => {
    git("add", "--all");
    git("commit", "--quiet", "--allow-empty", "-m", "fixture");
    return git("rev-parse", "HEAD");
  };
  write("apps/ios/App.swift");
  write("packages/junior/core.ts");
  const before = commit();
  const event = () => ({
    ref: "refs/heads/main",
    created: false,
    deleted: false,
    forced: false,
    before,
    after: git("rev-parse", "HEAD"),
  });
  return { cwd, write, commit, event };
}

test("accepts iOS-only pushes and checks the whole pushed range", (t) => {
  const repo = repository(t);
  repo.write("apps/ios/App.swift", "updated");
  repo.commit();
  assert.equal(isIosOnlyPush(repo.event(), repo.cwd), true);
  repo.write("packages/junior/core.ts", "updated");
  repo.commit();
  repo.write("apps/ios/App.swift", "updated again");
  repo.commit();
  assert.equal(isIosOnlyPush(repo.event(), repo.cwd), false);
});

test("a move into iOS still counts its source outside iOS", (t) => {
  const repo = repository(t);
  renameSync(
    join(repo.cwd, "packages/junior/core.ts"),
    join(repo.cwd, "apps/ios/core.ts"),
  );
  repo.commit();
  assert.equal(isIosOnlyPush(repo.event(), repo.cwd), false);
});

test("keeps full checks for empty, forced, new, and release-branch pushes", (t) => {
  const repo = repository(t);
  assert.equal(isIosOnlyPush(repo.event(), repo.cwd), false);
  repo.write("apps/ios/App.swift", "updated");
  repo.commit();
  for (const override of [
    { forced: true },
    { created: true },
    { deleted: true },
    { before: "0".repeat(40) },
    { ref: "refs/heads/release/1.0.0" },
    { ref: "refs/heads/core-next" },
  ]) {
    assert.equal(
      isIosOnlyPush({ ...repo.event(), ...override }, repo.cwd),
      false,
    );
  }
});

test("missing history fails instead of skipping tests", (t) => {
  const repo = repository(t);
  assert.throws(() =>
    isIosOnlyPush({ ...repo.event(), before: "1".repeat(40) }, repo.cwd),
  );
});
