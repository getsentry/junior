import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  modulesMatrix,
  prebuiltAppSpec,
  writeModulesMatrix,
} from "./ios-target-matrix.mjs";

const spec = {
  targetTemplates: {
    Module: {
      type: "library.static",
      sources: [{ path: "Modules/${target_name}" }],
    },
  },
  targets: {
    Base: { templates: ["Module"], dependencies: [{ package: "Kit" }] },
    Shared: { templates: ["Module"], dependencies: [{ target: "Base" }] },
    Area: {
      templates: ["Module"],
      dependencies: [{ target: "Shared" }, { target: "Base" }],
    },
    App: {
      type: "application",
      sources: ["App"],
      dependencies: [{ target: "Area" }],
    },
  },
};

test("a module's sources include those of every module it depends on", () => {
  assert.deepEqual(modulesMatrix(spec), {
    include: [
      {
        target: "Base",
        sources: "apps/ios/Modules/Base\napps/ios/Modules/Base/**",
      },
      {
        target: "Shared",
        sources:
          "apps/ios/Modules/Shared\napps/ios/Modules/Shared/**\napps/ios/Modules/Base\napps/ios/Modules/Base/**",
      },
      {
        target: "Area",
        sources: [
          "apps/ios/Modules/Area",
          "apps/ios/Modules/Area/**",
          "apps/ios/Modules/Shared",
          "apps/ios/Modules/Shared/**",
          "apps/ios/Modules/Base",
          "apps/ios/Modules/Base/**",
        ].join("\n"),
      },
    ],
  });
});

test("the app links the built libraries in place of the module targets", () => {
  const app = {
    ...spec,
    targets: {
      ...spec.targets,
      App: {
        type: "application",
        dependencies: [{ package: "Kit" }, { target: "Area" }],
      },
    },
  };
  assert.deepEqual(prebuiltAppSpec(app, "apps/ios/Modules"), {
    include: ["project.yml"],
    targets: {
      App: {
        settings: {
          base: { SWIFT_INCLUDE_PATHS: "$(inherited) $(SRCROOT)/Modules" },
        },
        "dependencies:REPLACE": [
          { package: "Kit" },
          { framework: "Modules/libArea.a", embed: false },
        ],
      },
    },
  });
});

test("a dependency on a target that does not exist fails", () => {
  const broken = {
    ...spec,
    targets: {
      Area: { templates: ["Module"], dependencies: [{ target: "Gone" }] },
    },
  };
  assert.throws(() => modulesMatrix(broken), /no target Gone/);
});

test("a project with no static libraries fails", () => {
  assert.throws(
    () => modulesMatrix({ targets: { App: spec.targets.App } }),
    /no static library targets/,
  );
});

test("the matrix of project.yml has every module, read with yq", async (t) => {
  try {
    execFileSync("yq", ["--version"]);
  } catch {
    t.skip("yq is not installed");
    return;
  }
  const outputs = {};
  const exec = {
    getExecOutput: async (command, args) => ({
      stdout: execFileSync(command, args, { encoding: "utf8" }),
    }),
  };
  const core = {
    info: () => undefined,
    setOutput: (name, value) => (outputs[name] = value),
  };
  const appSpecPath = path.join(
    await mkdtemp(path.join(tmpdir(), "ios-")),
    "app.json",
  );
  await writeModulesMatrix({
    core,
    exec,
    modulesDir: "apps/ios/Built",
    appSpecPath,
  });
  const targets = JSON.parse(outputs.matrix).include.map(
    (entry) => entry.target,
  );
  assert.deepEqual(targets, [
    "JuniorState",
    "JuniorComponents",
    "JuniorInbox",
    "JuniorConversations",
    "JuniorAutomations",
    "JuniorSettings",
  ]);
  const app = JSON.parse(await readFile(appSpecPath, "utf8")).targets.Junior;
  assert.deepEqual(
    app["dependencies:REPLACE"].filter((dependency) => dependency.framework),
    targets.map((target) => ({
      framework: `Built/lib${target}.a`,
      embed: false,
    })),
  );
});
