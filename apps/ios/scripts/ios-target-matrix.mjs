import { writeFile } from "node:fs/promises";
import path from "node:path";

const IOS_DIR = "apps/ios";
const SPEC_QUERY = '{"targetTemplates": .targetTemplates, "targets": .targets}';

function resolveTarget(spec, name) {
  const target = spec.targets[name];
  if (!target) throw new Error(`project.yml has no target ${name}`);
  const layers = [
    ...(target.templates ?? []).map(
      (template) => spec.targetTemplates?.[template],
    ),
    target,
  ];
  return {
    type: layers.findLast((layer) => layer?.type)?.type,
    sources: layers.flatMap((layer) => layer?.sources ?? []),
    dependencies: layers.flatMap((layer) => layer?.dependencies ?? []),
  };
}

function withDependencies(spec, name, seen = new Set()) {
  if (seen.has(name)) return seen;
  seen.add(name);
  for (const dependency of resolveTarget(spec, name).dependencies) {
    if (dependency.target) withDependencies(spec, dependency.target, seen);
  }
  return seen;
}

export function modulesMatrix(spec) {
  const include = Object.keys(spec.targets ?? {})
    .filter((name) => resolveTarget(spec, name).type === "library.static")
    .map((name) => {
      const paths = [...withDependencies(spec, name)].flatMap((target) =>
        resolveTarget(spec, target).sources.map((source) =>
          (typeof source === "string" ? source : source.path).replaceAll(
            "${target_name}",
            target,
          ),
        ),
      );
      const sources = [...new Set(paths)].flatMap((path) => [
        `${IOS_DIR}/${path}`,
        `${IOS_DIR}/${path}/**`,
      ]);
      return { target: name, sources: sources.join("\n") };
    });
  if (include.length === 0)
    throw new Error("project.yml has no static library targets");
  return { include };
}

export function prebuiltAppSpec(spec, modulesDir) {
  const modules = path.relative(IOS_DIR, modulesDir);
  const targets = Object.fromEntries(
    Object.keys(spec.targets ?? {})
      .filter((name) => resolveTarget(spec, name).type === "application")
      .map((name) => [
        name,
        {
          "dependencies:REPLACE": resolveTarget(spec, name).dependencies.map(
            (dependency) =>
              dependency.target &&
              resolveTarget(spec, dependency.target).type === "library.static"
                ? {
                    framework: `${modules}/lib${dependency.target}.a`,
                    embed: false,
                  }
                : dependency,
          ),
        },
      ]),
  );
  return { include: ["project.yml"], targets };
}

export async function writeModulesMatrix({
  core,
  exec,
  modulesDir,
  appSpecPath,
}) {
  const { stdout } = await exec.getExecOutput(
    "yq",
    ["-o=json", SPEC_QUERY, `${IOS_DIR}/project.yml`],
    {
      silent: true,
    },
  );
  const spec = JSON.parse(stdout);
  const matrix = modulesMatrix(spec);
  core.info(
    `Modules: ${matrix.include.map((entry) => entry.target).join(", ")}`,
  );
  core.setOutput("matrix", JSON.stringify(matrix));
  await writeFile(
    appSpecPath,
    `${JSON.stringify(prebuiltAppSpec(spec, modulesDir), null, 2)}\n`,
  );
}
